import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../api';
import NewsletterInvite from './NewsletterInvite';
import AddressListInput from './AddressListInput';
import { conversationTitle } from '../conversationTitle';
import { formatPhone } from '../phone';
import RichEditor, { isBlankHtml } from './RichEditor';
import { AttachmentPicker, FileInfo, MessageFiles, discardUploads } from './Attachments';
import MessageHtml from './MessageHtml';

type Status = 'OPEN' | 'WAITING' | 'CLOSED';
type Filter = 'open' | 'waiting' | 'closed' | 'all';
type Channel = 'CONTACT_FORM' | 'EMAIL' | 'NEWSLETTER_REPLY' | 'COMPOSED';
type Folder = 'INBOX' | 'UNROUTED' | 'SPAM';
type FolderFilter = 'inbox' | 'unrouted' | 'spam';

interface Summary { open: number; waiting: number; closed: number; unread: number; unrouted?: number; spam?: number }

// Mirrors server/src/lib/email/screening.ts
interface Screening {
  verdict: 'legit' | 'spam' | 'phishing' | 'unsure' | 'unscreened';
  reason: string;
  layer: 'routing' | 'rules' | 'manual' | 'trust' | 'auth' | 'files' | 'ai' | 'error';
  at: string;
  confidence?: number;
  model?: string;
  logOnly?: boolean;
  wouldMove?: boolean;
}

const VERDICT_LABEL: Record<Screening['verdict'], string> = {
  legit: 'Looks legitimate', spam: 'Spam', phishing: 'Phishing', unsure: 'Not sure', unscreened: 'Not screened',
};

/** One line on what the spam filter decided (part 5), or null when it didn't look at this conversation */
function filterSummary(s: Screening | null): string | null {
  if (!s || ['routing', 'rules', 'manual'].includes(s.layer)) return null;
  const pct = s.confidence !== undefined ? ` (${Math.round(s.confidence * 100)}% sure)` : '';
  const head = s.logOnly ? (s.wouldMove ? 'Spam filter, log only: would move to Spam' : 'Spam filter, log only') : 'Spam filter';
  return `${head} · ${VERDICT_LABEL[s.verdict]}${pct}: ${s.reason}`;
}

/** Flag in the list: the filter thinks it's spam (log only) or isn't sure */
function listFlag(s: Screening | null): string | null {
  if (!s) return null;
  if (s.logOnly && s.wouldMove) return `Filter: would be Spam · ${s.reason}`;
  if (s.layer === 'ai' && s.verdict === 'unsure') return `Filter: not sure · ${s.reason}`;
  return null;
}

export interface Mailbox { key: string; address: string; name: string; personal: boolean; active: boolean; isDefault: boolean; open: number }

interface ListItem {
  id: string;
  subject: string;
  title: string | null;
  status: Status;
  channel: Channel;
  mailbox: string;
  folder: Folder;
  recipient: string | null;
  screening: Screening | null;
  group: { id: string; name: string } | null;
  unread: boolean;
  lastMessageAt: string;
  messageCount: number;
  person: { id: string; name: string | null; email: string } | null;
  last: { direction: 'INBOUND' | 'OUTBOUND'; text: string; fromName: string | null; fromEmail: string } | null;
}

interface Message {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  fromEmail: string;
  fromName: string | null;
  toEmail: string;
  toEmails: string[];
  ccEmails: string[];
  bccEmails: string[];
  subject: string;
  text: string;
  quotedText: string | null;
  hasHtml: boolean; // fetch the sanitized HTML from /api/inbox/messages/:id/html
  createdAt: string;
  meta: { phone?: string } | null;
  attachments: { filename: string; contentType: string; size: number }[] | null; // what the email listed
  files: FileInfo[]; // what we have stored (part 4); older mail has none
  outboundEmail: { status: string; error: string | null } | null;
}

interface Detail {
  id: string;
  subject: string;
  title: string | null;
  status: Status;
  channel: Channel;
  mailbox: string;
  folder: Folder;
  recipient: string | null;
  screening: Screening | null;
  group: { id: string; name: string } | null;
  replyAll: { to: string[]; cc: string[] };
  createdAt: string;
  messages: Message[];
  person: {
    id: string;
    name: string | null;
    email: string;
    phone: string | null;
    notes: string | null;
    tags: string[];
    createdAt: string;
    newsletter: { active: boolean; confirmedAt: string | null; unsubscribedAt: string | null } | null;
    listSubscriptions: { active: boolean; confirmedAt: string | null; unsubscribedAt: string | null; list: { name: string } }[];
    conversations: { id: string; subject: string; title: string | null; status: Status; lastMessageAt: string }[];
  } | null;
}

const CHANNEL_LABEL: Record<Channel, string> = {
  CONTACT_FORM: 'Contact form',
  EMAIL: 'Email',
  NEWSLETTER_REPLY: 'Newsletter reply',
  COMPOSED: 'Sent from admin',
};

const STATUS_COLORS: Record<Status, [string, string]> = {
  OPEN: ['#e8efe8', '#2d4a2d'],
  WAITING: ['#fdf3e0', '#8a5a00'],
  CLOSED: ['#eee', '#666'],
};

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}

function useWide(minWidth: number) {
  const [wide, setWide] = useState(() => window.matchMedia(`(min-width: ${minWidth}px)`).matches);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${minWidth}px)`);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [minWidth]);
  return wide;
}

export default function AdminInbox({ onSummaryChange }: { onSummaryChange: (s: Summary) => void }) {
  const [filter, setFilter] = useState<Filter>('open');
  const [folder, setFolder] = useState<FolderFilter>('inbox');
  const [creatingFor, setCreatingFor] = useState<string | null>(null); // Unrouted address → new mailbox form
  const [mailbox, setMailbox] = useState(''); // '' = all mailboxes
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ListItem[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [loading, setLoading] = useState(true);
  const searchTimer = useRef<number | undefined>(undefined);
  const showSidebar = useWide(1280);

  // The nav badge always counts every mailbox; the tabs follow the mailbox filter
  const refreshSummary = useCallback(async (mb: string) => {
    const [all, boxes] = await Promise.all([
      apiFetch<Summary>('/api/inbox/summary'),
      apiFetch<Mailbox[]>('/api/inbox/mailboxes'),
    ]);
    onSummaryChange(all);
    setMailboxes(boxes);
    setSummary(mb ? await apiFetch<Summary>(`/api/inbox/summary?mailbox=${encodeURIComponent(mb)}`) : all);
  }, [onSummaryChange]);

  const loadList = useCallback(async (f: Filter, q: string, mb: string, fo: FolderFilter) => {
    // Unrouted and Spam show every status
    const params = new URLSearchParams({ status: fo === 'inbox' ? f : 'all', folder: fo });
    if (q.trim()) params.set('q', q.trim());
    if (mb && fo === 'inbox') params.set('mailbox', mb);
    setItems(await apiFetch<ListItem[]>(`/api/inbox/conversations?${params}`));
  }, []);

  useEffect(() => {
    Promise.all([loadList('open', '', '', 'inbox'), refreshSummary('')]).finally(() => setLoading(false));
  }, [loadList, refreshSummary]);

  useEffect(() => {
    window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => loadList(filter, query, mailbox, folder), query ? 300 : 0);
    return () => window.clearTimeout(searchTimer.current);
  }, [filter, query, mailbox, folder, loadList]);

  async function afterChange(id?: string) {
    await Promise.all([loadList(filter, query, mailbox, folder), refreshSummary(mailbox)]);
    if (id) setSelectedId(id);
  }

  function pickStatus(f: Filter) {
    setFolder('inbox');
    setFilter(f);
  }

  function pickFolder(fo: FolderFilter) {
    setFolder(fo);
    setSelectedId(null);
    setCreatingFor(null);
  }

  function pickMailbox(mb: string) {
    setMailbox(mb);
    refreshSummary(mb);
  }

  const multi = mailboxes.length > 1;
  const local = (key: string) => `${key}@`;

  if (loading) return <p style={{ color: '#888' }}>Loading…</p>;

  const tabs: [Filter, string, number | undefined][] = [
    ['open', 'Open', summary?.open],
    ['waiting', 'Waiting', summary?.waiting],
    ['closed', 'Closed', summary?.closed],
    ['all', 'All', undefined],
  ];

  return (
    <div style={styles.wrap}>
      <div style={styles.toolbar}>
        <h2 style={styles.heading}>Inbox</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {multi && folder === 'inbox' && (
            <select value={mailbox} onChange={(e) => pickMailbox(e.target.value)} style={styles.select} title="Mailbox">
              <option value="">All mailboxes</option>
              {mailboxes.map((m) => (
                <option key={m.key} value={m.key}>{m.address}{m.active ? '' : ' (off)'}{m.open ? ` (${m.open})` : ''}</option>
              ))}
            </select>
          )}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations…" style={styles.search} />
          <button onClick={() => { setComposing(true); setSelectedId(null); }} style={styles.btnPrimary}>Compose</button>
        </div>
      </div>

      <div style={styles.tabs}>
        {tabs.map(([key, label, count]) => (
          <button key={key} onClick={() => pickStatus(key)}
            style={{ ...styles.tab, ...(folder === 'inbox' && filter === key ? styles.tabActive : {}) }}>
            {label}{count !== undefined && <span style={styles.tabCount}>{count}</span>}
          </button>
        ))}
        <span style={styles.tabDivider} />
        {([['unrouted', 'Unrouted', summary?.unrouted], ['spam', 'Spam', summary?.spam]] as [FolderFilter, string, number | undefined][]).map(([key, label, count]) => (
          <button key={key} onClick={() => pickFolder(key)}
            title={key === 'unrouted' ? 'Mail sent to addresses that aren’t mailboxes' : 'Mail from blocked senders'}
            style={{ ...styles.tab, ...(folder === key ? styles.tabActive : {}) }}>
            {label}{!!count && <span style={styles.tabCount}>{count}</span>}
          </button>
        ))}
      </div>

      <div style={{ ...styles.panes, gridTemplateColumns: showSidebar ? '320px minmax(0,1fr) 260px' : '320px minmax(0,1fr)' }}>
        <div style={styles.list}>
          {items.length === 0 && (
            <p style={styles.empty}>
              {query ? `Nothing matches “${query}”.`
                : folder === 'unrouted' ? 'Nothing here: all mail went to a mailbox.'
                : folder === 'spam' ? 'No spam.'
                : filter === 'open' ? 'Nothing needs a reply. 🎉' : 'No conversations here.'}
            </p>
          )}
          {folder !== 'inbox' && items.length > 0 && (
            <p style={styles.folderNote}>
              {folder === 'unrouted'
                ? 'Sent to addresses that aren’t mailboxes. No notices, no People created.'
                : 'From blocked senders. No notices, no People created.'} Deleted after 30 days untouched.
            </p>
          )}
          {(folder === 'unrouted' ? groupByRecipient(items) : [[null, items] as const]).map(([address, group]) => (
            <div key={address ?? 'all'}>
              {address && (
                <div style={styles.groupHead}>
                  <span style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{address}</span>
                  <span style={{ color: '#999' }}>{group.length}</span>
                  <span style={{ flex: 1 }} />
                  <button onClick={() => { setCreatingFor(address); setSelectedId(null); setComposing(false); }}
                    style={styles.btnSm} title={`Make ${address} a mailbox and move these into it`}>Create mailbox</button>
                </div>
              )}
              {group.map((c) => (
            <button key={c.id} onClick={() => { setSelectedId(c.id); setComposing(false); setCreatingFor(null); }}
              className={`aa-pick${selectedId === c.id ? ' is-selected' : ''}`} style={styles.item}>
              <div style={styles.itemTop}>
                <span style={{ ...styles.itemName, fontWeight: c.unread ? 700 : 600 }}>
                  {c.unread && <span className="aa-dot" style={styles.dot} />}
                  {conversationTitle(c)}
                </span>
                <span style={styles.itemTime}>{ago(c.lastMessageAt)}</span>
              </div>
              <div style={styles.itemSubject}>{c.person?.name || c.person?.email || c.last?.fromEmail || 'Unknown'}</div>
              <div style={styles.itemSnippet}>
                {c.last?.direction === 'OUTBOUND' && <span style={{ color: '#2d4a2d' }}>You: </span>}
                {c.last?.text}
              </div>
              <div style={styles.itemMeta}>
                {multi && !mailbox && folder === 'inbox' && <span className="aa-badge" style={styles.mailboxBadge}>{local(c.mailbox)}</span>}
                {folder === 'spam' && c.recipient && <span className="aa-badge" style={styles.mailboxBadge}>{c.recipient}</span>}
                {c.group && <span className="aa-badge" style={styles.groupBadge}>{c.group.name}</span>}
                {folder === 'inbox' && filter === 'all' && <StatusBadge status={c.status} />}
                <span>{CHANNEL_LABEL[c.channel]}</span>
                {c.messageCount > 1 && <span>· {c.messageCount} messages</span>}
              </div>
              {folder === 'spam' && c.screening && <div style={styles.itemReason}>{c.screening.reason}</div>}
              {folder !== 'spam' && listFlag(c.screening) && <div style={styles.itemFlag}>{listFlag(c.screening)}</div>}
            </button>
              ))}
            </div>
          ))}
        </div>

        <div style={styles.threadPane}>
          {creatingFor ? (
            <CreateMailboxFrom address={creatingFor} onCancel={() => setCreatingFor(null)}
              onCreated={async () => { setCreatingFor(null); await afterChange(); }} />
          ) : composing ? (
            <Compose mailboxes={mailboxes} onCancel={() => setComposing(false)}
              onSent={async (id) => { setComposing(false); setFilter('waiting'); await afterChange(id); }} />
          ) : selectedId ? (
            <Thread key={selectedId} id={selectedId} onChanged={() => afterChange()} showSidebar={showSidebar}
              mailboxes={mailboxes} onOpenConversation={(id) => { setSelectedId(id); setComposing(false); }} />
          ) : (
            <p style={styles.empty}>Select a conversation, or Compose a new email.</p>
          )}
        </div>

        {showSidebar && <div id="inbox-sidebar" style={styles.sidebar} />}
      </div>
    </div>
  );
}

/** Unrouted conversations grouped by the address they were sent to, busiest address first. */
function groupByRecipient(items: ListItem[]): (readonly [string, ListItem[]])[] {
  const groups = new Map<string, ListItem[]>();
  for (const c of items) {
    const key = c.recipient ?? '(unknown address)';
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
}

/** Inbox → Unrouted → "Create mailbox": makes the address a Shared mailbox and moves its conversations in. */
function CreateMailboxFrom({ address, onCancel, onCreated }: {
  address: string; onCancel: () => void; onCreated: () => Promise<void>;
}) {
  const key = address.split('@')[0];
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/mailboxes', {
        method: 'POST',
        body: JSON.stringify({ key, name, kind: 'SHARED', adoptUnrouted: true }),
      });
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create the mailbox');
      setBusy(false);
    }
  }

  return (
    <div style={{ ...styles.thread, padding: '1rem 1.1rem', gap: 10 }}>
      <h3 style={styles.threadSubject}>Create mailbox {address}</h3>
      <p style={{ fontSize: '0.85rem', color: '#555', margin: 0, lineHeight: 1.5 }}>
        Mail to {address} will land in the Inbox from now on, and its Unrouted conversations move in now. You can
        send from it in Compose. It starts as a Shared mailbox; change its kind, signature or notices in
        Settings → Mailboxes.
      </p>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Name shown in From</span>
        <input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Abundance Architecture" style={styles.input} />
      </label>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
        {error && <span style={{ fontSize: '0.8rem', color: '#b22' }}>{error}</span>}
        <button onClick={onCancel} style={styles.btnSm}>Cancel</button>
        <button onClick={create} disabled={busy || !name.trim()} style={styles.btnPrimary}>
          {busy ? 'Creating…' : 'Create mailbox'}
        </button>
      </div>
    </div>
  );
}

/**
 * Folder state and actions for one conversation: a banner for Unrouted / Spam, and Mark as spam (blocks the
 * sender, optionally the whole domain) for anything someone sent us.
 */
function FolderBar({ detail, onMoved }: { detail: Detail; onMoved: (d: Detail) => void }) {
  const [confirmSpam, setConfirmSpam] = useState(false);
  const [wholeDomain, setWholeDomain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const sender = detail.messages.find((m) => m.direction === 'INBOUND')?.fromEmail;
  const domain = sender?.split('@')[1];
  const sharedDomain = !!domain && SHARED_DOMAINS.has(domain);

  async function act(path: string, body?: object) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const d = await apiFetch<Detail & { alsoMoved?: number; leftInInbox?: number; personRemoved?: boolean }>(`/api/inbox/conversations/${detail.id}/${path}`, {
        method: 'POST', body: JSON.stringify(body ?? {}),
      });
      const parts: string[] = [];
      if (d.personRemoved) parts.push('The sender was removed from People (nothing else linked them; Not spam adds them back)');
      if (d.alsoMoved) parts.push(`${d.alsoMoved} more Unrouted conversation${d.alsoMoved === 1 ? '' : 's'} from the same sender${d.alsoMoved === 1 ? '' : 's'} moved to Spam`);
      if (d.leftInInbox) parts.push(`${d.leftInInbox} Inbox conversation${d.leftInInbox === 1 ? '' : 's'} from them left in place (mark ${d.leftInInbox === 1 ? 'it' : 'each'} as spam yourself if needed)`);
      setDone(parts.length ? `${parts.join('. ')}.` : null);
      onMoved(d);
      setConfirmSpam(false);
      setWholeDomain(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  }

  const spamConfirm = confirmSpam && sender && (
    <div style={styles.folderActions}>
      <span>Block {sender} from now on?</span>
      {domain && (
        <label style={{ display: 'flex', gap: 4, alignItems: 'center', color: sharedDomain ? '#aaa' : undefined }}
          title={sharedDomain ? `${domain} is used by millions of people; only this sender can be blocked` : 'Also moves their waiting Unrouted mail to Spam'}>
          <input type="checkbox" checked={wholeDomain} disabled={sharedDomain} onChange={(e) => setWholeDomain(e.target.checked)} />
          everyone at {domain}
        </label>
      )}
      <span style={{ flex: 1 }} />
      <button onClick={() => setConfirmSpam(false)} style={styles.btnSm}>Cancel</button>
      <button onClick={() => act('spam', { wholeDomain })} disabled={busy} style={styles.btnDanger}>Mark as spam</button>
    </div>
  );

  const summary = filterSummary(detail.screening);

  if (detail.folder === 'INBOX') {
    if (!sender) return null;
    return (
      <>
        {summary && (
          <div style={{ ...styles.filterNote, ...(detail.screening?.wouldMove ? styles.filterNoteWarn : {}) }}
            title={detail.screening?.model ? `Checked by ${detail.screening.model}` : undefined}>
            {summary}
          </div>
        )}
        {!confirmSpam && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -4 }}>
            <button onClick={() => setConfirmSpam(true)} style={styles.linkBtn}>Mark as spam…</button>
          </div>
        )}
        {spamConfirm}
        {error && <div style={{ fontSize: '0.8rem', color: '#b22' }}>{error}</div>}
        {done && <div style={styles.doneNote}>{done}</div>}
      </>
    );
  }

  return (
    <div style={{ ...styles.folderBanner, ...(detail.folder === 'SPAM' ? styles.folderBannerSpam : {}) }}>
      <div>
        <strong>{detail.folder === 'SPAM' ? 'Spam' : 'Unrouted'}</strong>
        {' · '}{detail.screening?.reason ?? (detail.folder === 'SPAM' ? 'Blocked sender' : `Sent to ${detail.recipient ?? 'an unknown address'}`)}
      </div>
      {summary && detail.folder !== 'SPAM' && <div style={{ fontSize: '0.78rem' }}>{summary}</div>}
      {detail.folder === 'SPAM' && detail.screening?.layer === 'ai' && detail.screening.confidence !== undefined && (
        <div style={{ fontSize: '0.78rem' }}>
          Moved by the spam filter: {VERDICT_LABEL[detail.screening.verdict].toLowerCase()}, {Math.round(detail.screening.confidence * 100)}% sure.
        </div>
      )}
      {detail.folder === 'SPAM' ? (
        <div style={styles.folderActions}>
          <span style={{ flex: 1 }}>Not spam allows this sender from now on.</span>
          <button onClick={() => act('not-spam')} disabled={busy} style={styles.btnPrimary}>Not spam</button>
        </div>
      ) : !confirmSpam && (
        <div style={styles.folderActions}>
          <span style={{ flex: 1 }}>Replying also moves it to the Inbox.</span>
          <button onClick={() => setConfirmSpam(true)} disabled={busy} style={styles.btnSm}>Mark as spam…</button>
          <button onClick={() => act('move-to-inbox')} disabled={busy} style={styles.btnPrimary}>Move to Inbox</button>
        </div>
      )}
      {spamConfirm}
      {error && <div style={{ fontSize: '0.8rem', color: '#b22' }}>{error}</div>}
      {done && <div style={styles.doneNote}>{done}</div>}
    </div>
  );
}

/** Mirrors SHARED_DOMAINS in server/src/services/SenderRuleService.ts (the server enforces it) */
const SHARED_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com',
  'yandex.com', 'zoho.com', 'fastmail.com', 'hey.com',
]);

/** Conversation name, click to rename. Clearing it shows the email subject again. */
function EditableTitle({ detail, onSave }: { detail: Detail; onSave: (title: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const shown = conversationTitle(detail);

  function start() {
    setValue(detail.title ?? shown);
    setError(null);
    setEditing(true);
  }

  async function save() {
    try {
      await onSave(value.trim() === conversationTitle({ subject: detail.subject }) ? '' : value);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  }

  if (editing) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input autoFocus value={value} maxLength={200} onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false); }}
            placeholder={conversationTitle({ subject: detail.subject })}
            style={{ ...styles.input, fontSize: '0.95rem', fontWeight: 600, flex: 1 }} />
          <button onClick={save} style={styles.btnSm}>Save</button>
          <button onClick={() => setEditing(false)} style={styles.btnSm}>Cancel</button>
        </div>
        <span style={{ fontSize: '0.75rem', color: error ? '#b22' : '#999' }}>
          {error ?? 'Only renames it here; emails keep their subject. Clear it to show the subject again.'}
        </span>
      </div>
    );
  }

  return (
    <div>
      <h3 style={{ ...styles.threadSubject, cursor: 'pointer' }} onClick={start} title="Rename this conversation">
        {shown} <span style={{ fontSize: '0.75rem', color: '#aaa', fontWeight: 400 }}>✎</span>
      </h3>
      {detail.title && <div style={{ fontSize: '0.75rem', color: '#999' }}>Subject: {detail.subject}</div>}
    </div>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const [bg, fg] = STATUS_COLORS[status];
  return <span className="aa-badge" style={{ ...styles.badge, background: bg, color: fg }}>{status.toLowerCase()}</span>;
}

// ─── Thread ──────────────────────────────────────────────────────────────────

/** One conversation with its reply box. Also used inside People (showSidebar false). */
export function Thread({ id, onChanged, showSidebar, mailboxes, onOpenConversation }: {
  id: string; onChanged: () => void; showSidebar: boolean; mailboxes: Mailbox[];
  onOpenConversation?: (id: string) => void; // makes the sidebar's "Other conversations" clickable
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showBcc, setShowBcc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Reply-all by default: the server's suggestion, editable before sending
  function loadRecipients(d: Detail) {
    setTo(d.replyAll.to);
    setCc(d.replyAll.cc);
    setBcc([]);
  }

  useEffect(() => {
    setFiles([]); // unsent uploads from another thread are cleared by the server after a day
    apiFetch<Detail>(`/api/inbox/conversations/${id}`).then((d) => { setDetail(d); loadRecipients(d); onChanged(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Refresh after sidebar actions (e.g. newsletter invite) without touching list state
  const reload = () => apiFetch<Detail>(`/api/inbox/conversations/${id}`).then(setDetail);

  useEffect(() => { bottomRef.current?.scrollIntoView({ block: 'end' }); }, [detail?.messages.length]);

  async function send(close: boolean) {
    setBusy(true);
    setNotice({ text: 'Sending…' });
    try {
      const d = await apiFetch<Detail>(`/api/inbox/conversations/${id}/reply`, {
        method: 'POST', body: JSON.stringify({ html: body, close, to, cc, bcc, attachmentIds: files.map((f) => f.id) }),
      });
      setDetail(d);
      loadRecipients(d);
      setBody('');
      setFiles([]);
      setNotice({ text: close ? 'Sent and closed' : 'Sent — moved to Waiting' });
      onChanged();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Send failed', error: true });
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: Status) {
    await apiFetch(`/api/inbox/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    setDetail((d) => (d ? { ...d, status } : d));
    onChanged();
  }

  async function saveTitle(title: string) {
    const updated = await apiFetch<{ title: string | null }>(`/api/inbox/conversations/${id}`, {
      method: 'PATCH', body: JSON.stringify({ title }),
    });
    setDetail((d) => (d ? { ...d, title: updated.title } : d));
    onChanged();
  }

  if (!detail) return <p style={styles.empty}>Loading…</p>;

  const fromAddress = mailboxes.find((m) => m.key === detail.mailbox)?.address ?? `${detail.mailbox}@`;

  return (
    <div style={styles.thread}>
      <div style={styles.threadHeader}>
        <div style={{ minWidth: 0 }}>
          <EditableTitle detail={detail} onSave={saveTitle} />
          <div style={styles.threadMeta}>
            <StatusBadge status={detail.status} /> <span>{CHANNEL_LABEL[detail.channel]}</span>
            {mailboxes.length > 1 && <span style={styles.mailboxBadge}>{fromAddress}</span>}
            {detail.group && <span style={styles.groupBadge}>{detail.group.name}</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          {detail.status !== 'CLOSED'
            ? <button onClick={() => setStatus('CLOSED')} style={styles.btnSm}>Close</button>
            : <button onClick={() => setStatus('OPEN')} style={styles.btnSm}>Reopen</button>}
          {detail.status === 'WAITING' && <button onClick={() => setStatus('OPEN')} style={styles.btnSm}>Mark open</button>}
        </div>
      </div>

      <div style={{ padding: '0 1.1rem' }}>
        <FolderBar detail={detail} onMoved={(d) => { setDetail(d); onChanged(); }} />
      </div>

      <div style={styles.messages}>
        {detail.messages.map((m) => (
          <div key={m.id} style={{ ...styles.msg, ...(m.direction === 'OUTBOUND' ? styles.msgOut : {}) }}>
            <div style={styles.msgHead}>
              <span style={{ fontWeight: 600 }}>
                {m.direction === 'OUTBOUND' ? `You${mailboxes.length > 1 ? ` (${m.fromEmail})` : ''} → ${(m.toEmails.length ? m.toEmails : [m.toEmail]).join(', ')}` :(m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail)}
              </span>
              <span style={styles.msgTime}>{new Date(m.createdAt).toLocaleString()}</span>
            </div>
            <Participants m={m} />
            {m.meta?.phone && <div style={styles.msgExtra}>📞 {formatPhone(m.meta.phone)}</div>}
            <MessageContent m={m} />
            {m.outboundEmail && (
              <div style={{ ...styles.msgExtra, color: ['FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'].includes(m.outboundEmail.status) ? '#b22' : '#888' }}
                title={m.outboundEmail.error ?? undefined}>
                {m.outboundEmail.status.toLowerCase()}
              </div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div style={styles.replyBox}>
        <AddressListInput label="To" value={to} onChange={setTo} />
        <AddressListInput label="Cc" value={cc} onChange={setCc} placeholder="Add people to copy" />
        {showBcc && <AddressListInput label="Bcc" value={bcc} onChange={setBcc} placeholder="Hidden recipients" />}
        <RichEditor value={body} onChange={(html) => { setBody(html); setNotice(null); }} minHeight={130} maxHeight={320}
          placeholder={`Reply from ${fromAddress}… (signature is added automatically)`}
          onSubmit={() => { if (!busy && !isBlankHtml(body) && to.length) send(false); }} />
        <AttachmentPicker files={files} onChange={setFiles} disabled={busy} />
        <div style={styles.replyActions}>
          {!showBcc && <button onClick={() => setShowBcc(true)} style={styles.linkBtn}>Bcc</button>}
          {(to.join() !== detail.replyAll.to.join() || cc.join() !== detail.replyAll.cc.join()) && (
            <button onClick={() => loadRecipients(detail)} style={styles.linkBtn}>Reset to reply-all</button>
          )}
          <span style={{ flex: 1 }} />
          {notice && <span style={{ fontSize: '0.8rem', color: notice.error ? '#b22' : '#555' }}>{notice.text}</span>}
          <button onClick={() => send(true)} disabled={busy || isBlankHtml(body) || !to.length} style={styles.btnSm}>Send &amp; close</button>
          <button onClick={() => send(false)} disabled={busy || isBlankHtml(body) || !to.length} style={styles.btnPrimary}
            title="Send (Ctrl+Enter)">Send</button>
        </div>
      </div>

      {showSidebar && detail.person && <PersonSidebar person={detail.person} onChanged={reload} onOpenConversation={onOpenConversation} />}
    </div>
  );
}

// Who else was on a message: CC/BCC on ours; To/CC on inbound mail when it went to more than us
function Participants({ m }: { m: Message }) {
  const lines: [string, string[]][] = m.direction === 'OUTBOUND'
    ? [['Cc', m.ccEmails], ['Bcc', m.bccEmails]]
    : [['To', m.toEmails.length > 1 ? m.toEmails : []], ['Cc', m.ccEmails]];
  const shown = lines.filter(([, list]) => list.length);
  if (!shown.length) return null;
  return (
    <div style={{ ...styles.msgExtra, marginTop: -2, marginBottom: 6 }}>
      {shown.map(([label, list]) => <div key={label}>{label}: {list.join(', ')}</div>)}
    </div>
  );
}

// Formatted (HTML) when the message has it, else plain text; either can switch to the other. Then its files:
// embedded pictures are listed only when the text view is showing (the formatted view shows them in place)
function MessageContent({ m }: { m: Message }) {
  const [asText, setAsText] = useState(!m.hasHtml);
  const files = m.files?.length > 0
    ? <MessageFiles files={m.files} showInline={asText} />
    : m.attachments && m.attachments.length > 0 && (
      // Mail from before files were kept (or a file that didn't arrive): the original has it
      <div style={styles.msgExtra}>📎 {m.attachments.map((a) => a.filename).join(', ')} <em>(see the original in your email inbox)</em></div>
    );
  if (!asText) return <><MessageHtml messageId={m.id} onShowText={() => setAsText(true)} />{files}</>;
  return (
    <>
      <div style={styles.msgBody}>{m.text}</div>
      {m.quotedText && <QuotedText text={m.quotedText} />}
      {m.hasHtml && (
        <button onClick={() => setAsText(false)} style={{ ...styles.linkBtn, padding: 0, marginTop: 4, fontSize: '0.75rem' }}>
          Formatted
        </button>
      )}
      {files}
    </>
  );
}

// Earlier messages the sender's email client quoted below their reply — hidden by default
function QuotedText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: 8 }}>
      <button onClick={() => setOpen(!open)} style={styles.quoteToggle} title={open ? 'Hide quoted text' : 'Show quoted text'}>
        {open ? 'Hide quoted text' : '··· Show quoted text'}
      </button>
      {open && <div style={styles.quoted}>{text}</div>}
    </div>
  );
}

// Rendered into the third grid column (#inbox-sidebar) with a portal, so it can live with the thread's data
function PersonSidebar({ person, onChanged, onOpenConversation }: {
  person: NonNullable<Detail['person']>; onChanged: () => void; onOpenConversation?: (id: string) => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById('inbox-sidebar')); }, []);
  if (!slot) return null;
  const sub = person.newsletter;
  const subLabel = !sub ? 'Not subscribed' : !sub.active ? 'Unsubscribed' : sub.confirmedAt ? 'Subscribed' : 'Pending confirmation';
  return <SidebarPortal slot={slot}>
    <div style={styles.sideCard}>
      <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>{person.name || person.email}</div>
      {person.name && <div style={styles.sideMuted}>{person.email}</div>}
      {person.phone && <div style={styles.sideMuted}>📞 {formatPhone(person.phone)}</div>}
      <div style={styles.sideMuted}>Since {new Date(person.createdAt).toLocaleDateString()}</div>
      {person.tags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          {person.tags.map((t) => <span key={t} style={styles.tag}>{t}</span>)}
        </div>
      )}
    </div>
    <div style={styles.sideCard}>
      <div style={styles.sideTitle}>Newsletter</div>
      <div style={{ fontSize: '0.84rem' }}>{subLabel}</div>
      {person.listSubscriptions.filter((l) => l.active).map((l) => (
        <div key={l.list.name} style={styles.sideMuted}>· {l.list.name}{l.confirmedAt ? '' : ' (pending)'}</div>
      ))}
      <NewsletterInvite personId={person.id} newsletter={person.newsletter}
        lists={person.listSubscriptions} onInvited={onChanged} />
    </div>
    {person.notes && (
      <div style={styles.sideCard}>
        <div style={styles.sideTitle}>Notes</div>
        <div style={{ fontSize: '0.84rem', whiteSpace: 'pre-wrap' }}>{person.notes}</div>
      </div>
    )}
    {person.conversations.length > 0 && (
      <div style={styles.sideCard}>
        <div style={styles.sideTitle}>Other conversations</div>
        {person.conversations.map((c) => (
          <button key={c.id} onClick={() => onOpenConversation?.(c.id)} disabled={!onOpenConversation}
            className="aa-pick" style={styles.sideConv} title="Open this conversation">
            <StatusBadge status={c.status} /> {conversationTitle(c)}
          </button>
        ))}
      </div>
    )}
  </SidebarPortal>;
}

function SidebarPortal({ slot, children }: { slot: HTMLElement; children: React.ReactNode }) {
  return createPortal(<>{children}</>, slot);
}

// ─── Compose ─────────────────────────────────────────────────────────────────

interface GroupSummary { id: string; name: string; memberCount: number }
interface GroupDetail { id: string; name: string; members: { id: string; name: string | null; email: string }[] }

/** New email → new conversation. Also used inside Groups (prefilled group) and People (prefilled To). */
export function Compose({ mailboxes: allBoxes, initialGroupId = null, initialTo = [], onCancel, onSent }: {
  mailboxes: Mailbox[]; initialGroupId?: string | null; initialTo?: string[]; onCancel: () => void; onSent: (id: string) => void;
}) {
  const mailboxes = allBoxes.filter((m) => m.active); // switched-off mailboxes can't send
  // Always start from the Default From setting (not the Inbox's mailbox filter), so the sender is predictable
  const defaultBox = mailboxes.find((m) => m.isDefault) ?? mailboxes[0];
  const [from, setFrom] = useState(defaultBox?.key ?? '');
  const [to, setTo] = useState<string[]>(initialTo);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCopies, setShowCopies] = useState(false);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [group, setGroup] = useState<{ id: string; name: string } | null>(null);
  const [groupHidden, setGroupHidden] = useState(false); // add members as Bcc instead of To
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<GroupSummary[]>('/api/groups').then(setGroups).catch(() => setGroups([]));
    if (initialGroupId) addGroup(initialGroupId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addGroup(id: string, hidden: boolean) {
    if (!id) return;
    const g = await apiFetch<GroupDetail>(`/api/groups/${id}`);
    const emails = g.members.map((m) => m.email);
    if (hidden) { setBcc((cur) => [...cur, ...emails.filter((e) => !cur.includes(e))]); setShowCopies(true); }
    else setTo((cur) => [...cur, ...emails.filter((e) => !cur.includes(e))]);
    setGroup({ id: g.id, name: g.name });
  }

  const sender = mailboxes.find((m) => m.key === from);
  // An all-Bcc email still needs a To: address it to ourselves (that copy is ignored by the Inbox)
  const toFinal = to.length ? to : bcc.length && sender ? [sender.address] : [];

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const d = await apiFetch<Detail>('/api/inbox/conversations', {
        method: 'POST',
        body: JSON.stringify({
          to: toFinal, cc, bcc, subject, html: body, attachmentIds: files.map((f) => f.id),
          ...(from ? { from } : {}), ...(group ? { groupId: group.id } : {}),
        }),
      });
      onSent(d.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed');
    } finally {
      setBusy(false);
    }
  }

  const count = toFinal.length + cc.length + bcc.length;

  return (
    <div style={{ ...styles.thread, padding: '1rem 1.1rem', gap: 8, overflowY: 'auto' }}>
      <h3 style={styles.threadSubject}>New email</h3>
      {mailboxes.length > 1 && (
        <>
          <label style={styles.composeRow}>
            <span style={styles.composeLabel}>From</span>
            <select value={from} onChange={(e) => setFrom(e.target.value)}
              style={{ ...styles.input, flex: 1, ...(from !== defaultBox?.key ? styles.fromWarn : {}) }}>
              {mailboxes.map((m) => <option key={m.key} value={m.key}>{m.name} &lt;{m.address}&gt;{m.isDefault ? ' (default)' : ''}</option>)}
            </select>
          </label>
          {from !== defaultBox?.key && sender && (
            <div style={styles.fromWarnNote}>
              Sending as <strong>{sender.address}</strong>, not your default ({defaultBox?.address}).
            </div>
          )}
        </>
      )}
      {groups.length > 0 && (
        <div style={styles.composeRow}>
          <span style={styles.composeLabel}>Group</span>
          <select value="" onChange={(e) => addGroup(e.target.value, groupHidden)} style={{ ...styles.input, flex: 1 }}>
            <option value="">{group ? `${group.name} — add another group…` : 'Add a group’s members…'}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.memberCount})</option>)}
          </select>
          <label style={{ fontSize: '0.78rem', color: '#666', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
            title="Hidden: members get the email as Bcc and don't see each other; their replies come back to you individually">
            <input type="checkbox" checked={groupHidden} onChange={(e) => setGroupHidden(e.target.checked)} /> hide members (Bcc)
          </label>
        </div>
      )}
      {group && (
        <div style={{ fontSize: '0.75rem', color: '#777', marginLeft: 42 }}>
          This conversation will be filed under <span style={styles.groupBadge}>{group.name}</span>{' '}
          <button onClick={() => setGroup(null)} style={styles.linkBtn}>don’t file it</button>
        </div>
      )}
      <AddressListInput label="To" value={to} onChange={setTo} autoFocus={!initialGroupId}
        placeholder={bcc.length && sender ? `${sender.address} (when everyone is Bcc)` : 'Type a name or email'} />
      {showCopies ? (
        <>
          <AddressListInput label="Cc" value={cc} onChange={setCc} placeholder="Copy — everyone sees these" />
          <AddressListInput label="Bcc" value={bcc} onChange={setBcc} placeholder="Hidden recipients" />
        </>
      ) : (
        <div style={{ marginLeft: 42 }}><button onClick={() => setShowCopies(true)} style={styles.linkBtn}>Cc / Bcc</button></div>
      )}
      <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" style={styles.input} />
      <RichEditor value={body} onChange={setBody} minHeight={240} placeholder="Message… (signature is added automatically)" />
      <AttachmentPicker files={files} onChange={setFiles} disabled={busy} />
      <div style={styles.replyActions}>
        {error && <span style={{ fontSize: '0.8rem', color: '#b22' }}>{error}</span>}
        <button onClick={() => { discardUploads(files); onCancel(); }} style={styles.btnSm} disabled={busy}>Cancel</button>
        <button onClick={send} style={styles.btnPrimary} disabled={busy || !toFinal.length || !subject.trim() || isBlankHtml(body)}>
          {busy ? 'Sending…' : count > 1 ? `Send to ${count}` : 'Send'}
        </button>
      </div>
      <p style={{ fontSize: '0.75rem', color: '#999', margin: 0 }}>
        Sent from {sender?.address ?? 'your site address'} as one email. Replies come back into this conversation (a copy
        also reaches your email inbox). Everyone in To and Cc sees each other and can reply-all.
      </p>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', height: 'calc(100vh - 4rem)' },
  toolbar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: '0.75rem', flexWrap: 'wrap' },
  heading: { fontSize: '1.1rem', fontWeight: 600, margin: 0 },
  search: { border: '1px solid #ddd', borderRadius: 4, padding: '0.4rem 0.65rem', fontSize: '0.85rem', fontFamily: 'inherit', width: 260 },
  select: { border: '1px solid #ddd', borderRadius: 4, padding: '0.4rem 0.5rem', fontSize: '0.85rem', fontFamily: 'inherit', background: 'white' },
  composeRow: { display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.85rem', color: '#555' },
  composeLabel: { width: 34, flexShrink: 0, fontSize: '0.8rem', color: '#777' },
  sideConv: { display: 'block', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', borderRadius: 4, padding: '0.25rem 0.3rem', marginBottom: 2, fontSize: '0.82rem', fontFamily: 'inherit', cursor: 'pointer' },
  fromWarn: { borderColor: '#d9a441', background: '#fdf6e7' },
  fromWarnNote: { fontSize: '0.78rem', color: '#8a5a00', background: '#fdf6e7', border: '1px solid #f0dcae', borderRadius: 4, padding: '0.35rem 0.6rem', marginLeft: 42 },
  groupBadge: { borderRadius: 3, fontSize: '0.66rem', fontWeight: 600, padding: '1px 6px', background: '#f3ecf8', color: '#5b3a7a' },
  linkBtn: { background: 'transparent', border: 'none', color: '#2d4a2d', fontSize: '0.78rem', cursor: 'pointer', padding: '0 4px', textDecoration: 'underline' },
  mailboxBadge: { borderRadius: 3, fontSize: '0.66rem', fontWeight: 600, padding: '1px 6px', background: '#eef0f4', color: '#4a5568' },
  tabs: { display: 'flex', gap: 4, borderBottom: '1px solid #e5e5e5', marginBottom: '0.75rem' },
  tab: { background: 'transparent', border: 'none', borderBottom: '2px solid transparent', padding: '0.45rem 0.85rem', fontSize: '0.85rem', color: '#777', cursor: 'pointer', marginBottom: -1 },
  // Full borderBottom, never just borderBottomColor: React clears a removed longhand to the default
  // (currentColor), which left a grey underline on every previously active tab
  tabActive: { color: '#1a1917', borderBottom: '2px solid #2d4a2d', fontWeight: 500 },
  tabCount: { marginLeft: 6, fontSize: '0.72rem', color: '#999' },
  tabDivider: { width: 1, background: '#e5e5e5', margin: '0.4rem 0.5rem' },
  folderNote: { fontSize: '0.75rem', color: '#888', margin: '0.25rem 0.25rem 0.5rem', lineHeight: 1.4 },
  groupHead: { display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', color: '#444', padding: '0.6rem 0.25rem 0.35rem', borderBottom: '1px solid #eee', marginBottom: 4 },
  itemReason: { fontSize: '0.7rem', color: '#a33', marginTop: 2 },
  itemFlag: { fontSize: '0.7rem', color: '#8a5a00', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  filterNote: { fontSize: '0.78rem', color: '#556', background: '#f6f6f2', border: '1px solid #e6e4da', borderRadius: 6, padding: '0.4rem 0.6rem', marginTop: '0.6rem' },
  filterNoteWarn: { color: '#7a4b00', background: '#fdf6e7', border: '1px solid #f0dcae' },
  folderBanner: { background: '#f4f6fa', border: '1px solid #dde3ee', borderRadius: 6, padding: '0.6rem 0.75rem', marginTop: '0.6rem', fontSize: '0.83rem', color: '#334', display: 'flex', flexDirection: 'column', gap: 8 },
  folderBannerSpam: { background: '#fbf1f1', border: '1px solid #efd5d5', color: '#533' },
  folderActions: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.8rem', color: '#555' },
  doneNote: { fontSize: '0.8rem', color: '#2d4a2d', background: '#eef4ee', borderRadius: 4, padding: '0.4rem 0.6rem' },
  btnDanger: { background: '#a33', color: 'white', border: 'none', borderRadius: 4, padding: '0.4rem 0.95rem', fontSize: '0.8rem', cursor: 'pointer' },
  panes: { display: 'grid', gap: '0.9rem', flex: 1, minHeight: 0 },
  list: { overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 2 },
  empty: { color: '#888', fontSize: '0.88rem', padding: '1rem 0.25rem' },
  item: { textAlign: 'left', background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, padding: '0.65rem 0.8rem', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: 2 },
  itemTop: { display: 'flex', justifyContent: 'space-between', gap: 8 },
  itemName: { fontSize: '0.85rem', color: '#1a1917', display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  dot: { width: 7, height: 7, borderRadius: 4, background: '#2d4a2d', flexShrink: 0 },
  itemTime: { fontSize: '0.72rem', color: '#999', flexShrink: 0 },
  itemSubject: { fontSize: '0.84rem', color: '#333', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  itemSnippet: { fontSize: '0.78rem', color: '#888', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' },
  itemMeta: { fontSize: '0.7rem', color: '#aaa', display: 'flex', gap: 4, alignItems: 'center', marginTop: 2 },
  badge: { borderRadius: 3, fontSize: '0.66rem', fontWeight: 600, padding: '1px 6px' },
  threadPane: { minHeight: 0, display: 'flex', flexDirection: 'column' },
  thread: { background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 },
  threadHeader: { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '0.85rem 1.1rem', borderBottom: '1px solid #f0f0f0' },
  threadSubject: { fontSize: '1rem', fontWeight: 600, margin: 0 },
  threadMeta: { display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.75rem', color: '#999', marginTop: 4 },
  messages: { flex: 1, overflowY: 'auto', padding: '0.9rem 1.1rem', display: 'flex', flexDirection: 'column', gap: 10 },
  msg: { border: '1px solid #eee', borderRadius: 6, padding: '0.7rem 0.85rem', background: '#fafafa', maxWidth: '92%' },
  msgOut: { background: '#f1f6f1', borderColor: '#dfe9df', alignSelf: 'flex-end' },
  msgHead: { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: '0.78rem', color: '#444', marginBottom: 6, flexWrap: 'wrap' },
  msgTime: { color: '#999' },
  msgBody: { fontSize: '0.88rem', color: '#222', lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  quoteToggle: { background: 'transparent', border: '1px solid #e0e0e0', borderRadius: 10, padding: '1px 8px', fontSize: '0.72rem', color: '#888', cursor: 'pointer' },
  quoted: { marginTop: 6, paddingLeft: 10, borderLeft: '2px solid #e0e0e0', fontSize: '0.8rem', color: '#888', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  msgExtra: { fontSize: '0.74rem', color: '#888', marginTop: 6 },
  replyBox: { borderTop: '1px solid #f0f0f0', padding: '0.75rem 1.1rem', display: 'flex', flexDirection: 'column', gap: 8 },
  replyInput: { border: '1px solid #ddd', borderRadius: 4, padding: '0.6rem 0.7rem', fontSize: '0.88rem', fontFamily: 'inherit', lineHeight: 1.5, resize: 'vertical' },
  replyActions: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
  input: { border: '1px solid #ddd', borderRadius: 4, padding: '0.5rem 0.65rem', fontSize: '0.88rem', fontFamily: 'inherit' },
  sidebar: { overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 },
  sideCard: { background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, padding: '0.75rem 0.85rem' },
  sideTitle: { fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#999', marginBottom: 6 },
  sideMuted: { fontSize: '0.8rem', color: '#777', marginTop: 2, wordBreak: 'break-all' },
  tag: { background: '#eee', color: '#555', borderRadius: 3, fontSize: '0.68rem', padding: '1px 6px' },
  btnSm: { background: 'white', border: '1px solid #ddd', borderRadius: 4, padding: '0.35rem 0.85rem', fontSize: '0.8rem', cursor: 'pointer' },
  btnPrimary: { background: '#2d4a2d', color: 'white', border: 'none', borderRadius: 4, padding: '0.4rem 0.95rem', fontSize: '0.8rem', cursor: 'pointer' },
};
