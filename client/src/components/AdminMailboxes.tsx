import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import RichEditor from './RichEditor';

// Settings → Mailboxes: the addresses that receive into the Inbox and send from Compose.
// Server rules live in server/src/services/MailboxService.ts.

type Kind = 'SHARED' | 'PERSONAL' | 'AUTOMATED';

interface Owner { id: string; name: string | null; email: string }

interface MailboxRow {
  id: string;
  key: string;
  address: string;
  kind: Kind;
  name: string;
  ownerId: string | null;
  owner: Owner | null;
  signature: string;
  notifyEmail: string | null;
  isDefault: boolean;
  active: boolean;
  conversations: number;
}

interface Draft {
  key: string;
  kind: Kind;
  name: string;
  ownerId: string;
  signature: string;
  notifyEmail: string;
}

const KIND_LABEL: Record<Kind, string> = { SHARED: 'Shared', PERSONAL: 'Personal', AUTOMATED: 'Automated' };
const KIND_HELP = 'Shared: a site address; replies to it come back into the conversation. Personal: one person’s own address (one each); people reply to the address itself.';

function toDraft(m: MailboxRow): Draft {
  return { key: m.key, kind: m.kind, name: m.name, ownerId: m.ownerId ?? '', signature: m.signature, notifyEmail: m.notifyEmail ?? '' };
}

const EMPTY: Draft = { key: '', kind: 'SHARED', name: '', ownerId: '', signature: '', notifyEmail: '' };

export default function AdminMailboxes() {
  const [rows, setRows] = useState<MailboxRow[]>([]);
  const [owners, setOwners] = useState<Owner[]>([]);
  const [siteDomain, setSiteDomain] = useState('');
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);

  async function load() {
    const data = await apiFetch<{ mailboxes: MailboxRow[]; owners: Owner[]; domain: string }>('/api/mailboxes');
    setRows(data.mailboxes);
    setOwners(data.owners);
    setSiteDomain(data.domain);
  }

  useEffect(() => { load().finally(() => setLoading(false)); }, []);

  if (loading) return <p style={{ color: '#888' }}>Loading…</p>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: 720 }}>
      <p style={styles.intro}>
        Mail sent to these addresses lands in the Inbox, and you can send from them in Compose. Switching a mailbox off
        hides it from Compose; its conversations stay, and replies in them go out from the site address.
        Mailboxes are never deleted.
      </p>
      {rows.map((m) => (
        <MailboxCard key={m.id} mailbox={m} owners={owners} onSaved={load} />
      ))}
      {adding ? (
        <NewMailbox owners={owners} domain={siteDomain} onCancel={() => setAdding(false)}
          onCreated={async () => { setAdding(false); await load(); }} />
      ) : (
        <div><button onClick={() => setAdding(true)} style={styles.btnPrimary}>Add mailbox</button></div>
      )}
      <SenderRules />
    </div>
  );
}

interface SenderRule { id: string; kind: 'ALLOW' | 'BLOCK'; pattern: string; createdAt: string }

/** The allow/block list built by Not spam / Mark as spam in the Inbox. Removing a rule doesn't move any mail. */
function SenderRules() {
  const [rules, setRules] = useState<SenderRule[] | null>(null);

  useEffect(() => { apiFetch<SenderRule[]>('/api/inbox/sender-rules').then(setRules).catch(() => setRules([])); }, []);

  async function remove(id: string) {
    await apiFetch(`/api/inbox/sender-rules/${id}`, { method: 'DELETE' });
    setRules((r) => r?.filter((x) => x.id !== id) ?? null);
  }

  return (
    <section style={styles.card}>
      <h3 style={styles.groupTitle}>Blocked and allowed senders</h3>
      <span style={styles.help}>
        Added by Mark as spam and Not spam in the Inbox. New mail from a blocked sender goes to Spam; an allowed
        address is never blocked, even inside a blocked domain. Removing a rule doesn’t move mail already filed.
      </span>
      {rules === null ? <span style={styles.help}>Loading…</span>
        : rules.length === 0 ? <span style={styles.help}>None yet.</span>
        : rules.map((r) => (
          <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.85rem' }}>
            <span style={{ ...styles.ruleKind, ...(r.kind === 'BLOCK' ? styles.ruleBlock : styles.ruleAllow) }}>
              {r.kind === 'BLOCK' ? 'Blocked' : 'Allowed'}
            </span>
            <span style={{ flex: 1 }}>{r.pattern.startsWith('@') ? `everyone at ${r.pattern.slice(1)}` : r.pattern}</span>
            <span style={{ color: '#999', fontSize: '0.75rem' }}>{new Date(r.createdAt).toLocaleDateString()}</span>
            <button onClick={() => remove(r.id)} style={styles.btnSecondary}>Remove</button>
          </div>
        ))}
    </section>
  );
}

function MailboxFields({ draft, setDraft, owners, isDefault }: {
  draft: Draft; setDraft: (d: Draft) => void; owners: Owner[]; isDefault: boolean;
}) {
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  return (
    <>
      <div style={styles.row}>
        <label style={{ ...styles.field, flex: 2 }}>
          <span style={styles.label}>Name shown in From</span>
          <input value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} style={styles.input} />
        </label>
        <label style={{ ...styles.field, flex: 1 }}>
          <span style={styles.label}>Kind</span>
          <select value={draft.kind} disabled={isDefault} title={KIND_HELP}
            onChange={(e) => set({ kind: e.target.value as Kind })} style={styles.input}>
            <option value="SHARED">Shared</option>
            <option value="PERSONAL">Personal</option>
          </select>
        </label>
        {draft.kind === 'PERSONAL' && (
          <label style={{ ...styles.field, flex: 2 }}>
            <span style={styles.label}>Owner</span>
            <select value={draft.ownerId} onChange={(e) => set({ ownerId: e.target.value })} style={styles.input}>
              <option value="">Choose…</option>
              {owners.map((o) => <option key={o.id} value={o.id}>{o.name ? `${o.name} (${o.email})` : o.email}</option>)}
            </select>
          </label>
        )}
      </div>
      {/* A div, not a label: a label would forward clicks to the editor's first toolbar button */}
      <div style={styles.field}>
        <span style={styles.label}>Signature</span>
        <span style={styles.help}>Added below every email sent from this mailbox. To link text, select it and press 🔗.</span>
        <RichEditor value={draft.signature} onChange={(html) => set({ signature: html })} minHeight={70} compact />
      </div>
      <label style={styles.field}>
        <span style={styles.label}>Send new-mail notices to</span>
        <span style={styles.help}>Where the “new email” notice goes. Leave empty to use the site’s admin notify address.</span>
        <input type="email" value={draft.notifyEmail} placeholder="Admin notify address"
          onChange={(e) => set({ notifyEmail: e.target.value })} style={styles.input} />
      </label>
    </>
  );
}

function MailboxCard({ mailbox: m, owners, onSaved }: { mailbox: MailboxRow; owners: Owner[]; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState<Draft>(toDraft(m));
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const initial = toDraft(m);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  useEffect(() => { setDraft(toDraft(m)); }, [m]);

  async function patch(body: Record<string, unknown>) {
    setStatus({ text: 'Saving…' });
    try {
      await apiFetch(`/api/mailboxes/${m.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      await onSaved();
      setStatus({ text: 'Saved' });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : 'Save failed', error: true });
    }
  }

  function save() {
    patch({
      name: draft.name,
      kind: draft.kind,
      ownerId: draft.kind === 'PERSONAL' ? draft.ownerId || null : null,
      signature: draft.signature,
      notifyEmail: draft.notifyEmail.trim() || null,
    });
  }

  return (
    <section style={{ ...styles.card, ...(m.active ? {} : styles.cardOff) }}>
      <div style={styles.cardHead}>
        <div>
          <div style={styles.address}>{m.address}</div>
          <div style={styles.meta}>
            {KIND_LABEL[m.kind]}
            {m.isDefault && ' · site address'}
            {m.owner && ` · ${m.owner.name ?? m.owner.email}`}
            {` · ${m.conversations} conversation${m.conversations === 1 ? '' : 's'}`}
            {!m.active && ' · switched off'}
          </div>
        </div>
        {!m.isDefault && (
          <button onClick={() => patch({ active: !m.active })} style={styles.btnSecondary}>
            {m.active ? 'Switch off' : 'Switch on'}
          </button>
        )}
      </div>
      <MailboxFields draft={draft} setDraft={(d) => { setDraft(d); setStatus(null); }} owners={owners} isDefault={m.isDefault} />
      <div style={styles.footer}>
        {status && <span style={{ fontSize: '0.78rem', color: status.error ? '#b22' : '#555' }}>{status.text}</span>}
        {dirty && <button onClick={() => { setDraft(initial); setStatus(null); }} style={styles.btnSecondary}>Undo</button>}
        <button onClick={save} disabled={!dirty} style={dirty ? styles.btnPrimary : styles.btnDisabled}>Save</button>
      </div>
    </section>
  );
}

function NewMailbox({ owners, domain, onCancel, onCreated }: {
  owners: Owner[]; domain: string; onCancel: () => void; onCreated: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function create() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/mailboxes', {
        method: 'POST',
        body: JSON.stringify({
          key: draft.key.trim().toLowerCase(),
          kind: draft.kind,
          name: draft.name,
          ownerId: draft.kind === 'PERSONAL' ? draft.ownerId || null : null,
          signature: draft.signature,
          notifyEmail: draft.notifyEmail.trim() || null,
        }),
      });
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t add the mailbox');
      setSaving(false);
    }
  }

  return (
    <section style={styles.card}>
      <h3 style={styles.groupTitle}>New mailbox</h3>
      <label style={styles.field}>
        <span style={styles.label}>Address</span>
        <span style={styles.help}>Can’t be changed later.</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input value={draft.key} autoFocus maxLength={64} placeholder="e.g. info"
            onChange={(e) => setDraft({ ...draft, key: e.target.value.toLowerCase().replace(/\s/g, '') })}
            style={{ ...styles.input, maxWidth: 220 }} />
          <span style={{ color: '#666', fontSize: '0.9rem' }}>@{domain}</span>
        </div>
      </label>
      <MailboxFields draft={draft} setDraft={setDraft} owners={owners} isDefault={false} />
      <p style={styles.note}>
        Mail to the new address reaches the Inbox once the email Worker passes all mail to the app (Worker v2).
        Until that's deployed, the address also has to be in the Worker's APP_LOCAL_PARTS. Sending works right away.
      </p>
      <div style={styles.footer}>
        {error && <span style={{ fontSize: '0.78rem', color: '#b22' }}>{error}</span>}
        <button onClick={onCancel} style={styles.btnSecondary}>Cancel</button>
        <button onClick={create} disabled={saving || !draft.key.trim() || !draft.name.trim()}
          style={saving || !draft.key.trim() || !draft.name.trim() ? styles.btnDisabled : styles.btnPrimary}>
          {saving ? 'Adding…' : 'Add mailbox'}
        </button>
      </div>
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  intro: { fontSize: '0.85rem', color: '#666', margin: 0, lineHeight: 1.5 },
  card: { background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, padding: '1.1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: 12 },
  cardOff: { background: '#fafafa', opacity: 0.85 },
  cardHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  address: { fontSize: '1rem', fontWeight: 600, color: '#1a1917' },
  meta: { fontSize: '0.78rem', color: '#888', marginTop: 2 },
  groupTitle: { fontSize: '0.8rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#888', margin: 0 },
  row: { display: 'flex', gap: 12, flexWrap: 'wrap' },
  field: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 160 },
  label: { fontSize: '0.85rem', fontWeight: 600, color: '#333' },
  help: { fontSize: '0.78rem', color: '#777', lineHeight: 1.4 },
  note: { fontSize: '0.78rem', color: '#8a6d1a', background: '#fdf8e8', border: '1px solid #f0e4bd', borderRadius: 4, padding: '0.5rem 0.7rem', margin: 0, lineHeight: 1.45 },
  input: { border: '1px solid #ddd', borderRadius: 4, padding: '0.5rem 0.65rem', fontSize: '0.9rem', fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' },
  footer: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  btnPrimary: { background: '#2d4a2d', color: 'white', border: 'none', borderRadius: 4, padding: '0.4rem 0.95rem', fontSize: '0.8rem', cursor: 'pointer' },
  btnSecondary: { background: 'white', color: '#333', border: '1px solid #ccc', borderRadius: 4, padding: '0.35rem 0.85rem', fontSize: '0.8rem', cursor: 'pointer' },
  btnDisabled: { background: '#eee', color: '#aaa', border: 'none', borderRadius: 4, padding: '0.4rem 0.95rem', fontSize: '0.8rem', cursor: 'default' },
  ruleKind: { fontSize: '0.7rem', fontWeight: 600, borderRadius: 10, padding: '0.1rem 0.5rem' },
  ruleBlock: { background: '#fbe9e9', color: '#a33' },
  ruleAllow: { background: '#e8efe8', color: '#2d4a2d' },
};
