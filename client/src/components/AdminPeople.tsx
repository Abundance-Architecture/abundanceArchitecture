import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import NewsletterInvite from './NewsletterInvite';
import { conversationTitle } from '../conversationTitle';
import { formatPhone } from '../phone';
import { Thread, Compose, Mailbox } from './AdminInbox';
import EmailView from './EmailView';

/** What the right pane shows: the person, one of their conversations / sent emails, or a new email to them. */
type PaneView = { kind: 'person' } | { kind: 'conversation'; id: string } | { kind: 'email'; id: string } | { kind: 'compose' };

const PANE_LABEL: Record<Exclude<PaneView['kind'], 'person'>, string> = {
  conversation: 'Conversation', email: 'Sent email', compose: 'New email',
};

interface Newsletter {
  active: boolean;
  confirmedAt: string | null;
  unsubscribedAt?: string | null;
  sourceSite: string;
  subscribedAt: string;
}

interface SentEmail {
  id: string;
  subject: string;
  kind: string;
  status: string;
  createdAt: string;
}

type SubState = 'confirmed' | 'pending' | 'unsubscribed';

function subState(n: Newsletter): SubState {
  if (!n.active) return 'unsubscribed';
  return n.confirmedAt ? 'confirmed' : 'pending';
}

interface Person {
  id: string;
  name: string | null;
  email: string;
  phone: string | null;
  notes: string | null;
  tags: string[];
  isAdmin: boolean;
  createdAt: string;
  newsletter: Newsletter | null;
  _count?: { conversations: number };
  conversations?: ConversationSummary[];
  outboundEmails?: SentEmail[];
  groupMemberships?: { group: { id: string; name: string } }[];
  listSubscriptions?: { active: boolean; confirmedAt: string | null; unsubscribedAt?: string | null; list: { key: string; name: string } }[];
}

interface ConversationSummary {
  id: string;
  subject: string;
  title: string | null;
  status: 'OPEN' | 'WAITING' | 'CLOSED';
  channel: string;
  lastMessageAt: string;
}

export default function AdminPeople() {
  const [people, setPeople] = useState<Person[]>([]);
  const [selected, setSelected] = useState<Person | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', notes: '' });
  const [query, setQuery] = useState('');
  const [view, setView] = useState<PaneView>({ kind: 'person' });
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);

  // Client-side search: every word must match name, email, phone, notes or a tag.
  // Fine at current scale; move server-side when the list grows into the thousands.
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = words.length
    ? people.filter((p) => {
        const hay = [p.name, p.email, p.phone, p.notes, ...p.tags].filter(Boolean).join(' ').toLowerCase();
        return words.every((w) => hay.includes(w));
      })
    : people;

  useEffect(() => {
    apiFetch<Person[]>('/api/people')
      .then(setPeople)
      .finally(() => setLoading(false));
  }, []);

  async function selectPerson(p: Person) {
    const detail = await apiFetch<Person>(`/api/people/${p.id}`);
    setSelected(detail);
    setForm({ name: detail.name ?? '', phone: formatPhone(detail.phone), notes: detail.notes ?? '' });
    setEditing(false);
    setView({ kind: 'person' });
  }

  // Refresh the selected person's data (e.g. after replying in a conversation) without leaving the current view
  async function refreshSelected() {
    if (!selected) return;
    setSelected(await apiFetch<Person>(`/api/people/${selected.id}`));
  }

  async function openPane(next: Exclude<PaneView, { kind: 'person' }>) {
    if (!mailboxes.length && next.kind !== 'email') setMailboxes(await apiFetch<Mailbox[]>('/api/inbox/mailboxes'));
    setView(next);
  }

  const openConversation = (id: string) => openPane({ kind: 'conversation', id });

  async function saveEdit() {
    if (!selected) return;
    const updated = await apiFetch<Person>(`/api/people/${selected.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: form.name || null, phone: form.phone || null, notes: form.notes || null }),
    });
    setSelected(updated);
    setPeople((prev) => prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
    setEditing(false);
  }

  async function deletePerson(id: string) {
    if (!confirm('Delete this person and all their data?')) return;
    await apiFetch(`/api/people/${id}`, { method: 'DELETE' });
    setPeople((prev) => prev.filter((p) => p.id !== id));
    setSelected(null);
  }

  function copyEmails() {
    const confirmed = people.filter((p) => p.newsletter && subState(p.newsletter) === 'confirmed');
    navigator.clipboard.writeText(confirmed.map((p) => p.email).join(', '));
    alert(`Copied ${confirmed.length} confirmed subscriber emails`);
  }

  if (loading) return <p style={{ color: '#888' }}>Loading…</p>;

  return (
    <div style={styles.wrap}>
      <div style={styles.toolbar}>
        <h2 style={styles.heading}>
          People <span style={styles.count}>{words.length ? `${visible.length} of ${people.length}` : people.length}</span>
        </h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email, notes, tags…"
            style={styles.search}
            autoFocus
          />
          <button onClick={copyEmails} style={styles.btnSm}>Copy subscriber emails</button>
        </div>
      </div>

      <div style={styles.layout}>
        <div style={{ ...styles.list, ...(selected ? styles.listNarrow : {}) }}>
          {visible.length === 0 && <p style={{ color: '#888', fontSize: '0.85rem' }}>No one matches “{query}”.</p>}
          {visible.map((p) => (
            <div
              key={p.id}
              role="button"
              tabIndex={0}
              onClick={() => selectPerson(p)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectPerson(p); } }}
              className={`aa-pick${selected?.id === p.id ? ' is-selected' : ''}`}
              style={styles.card}
            >
              <div style={styles.cardName}>{p.name ?? <em style={{ color: '#aaa' }}>no name</em>}</div>
              <div style={styles.cardEmail}>{p.email}</div>
              <div style={styles.badges}>
                {p.newsletter && subState(p.newsletter) === 'confirmed' && <span className="aa-badge" style={styles.badgeGreen}>subscriber</span>}
                {p.newsletter && subState(p.newsletter) === 'pending' && <span className="aa-badge" style={styles.badgeAmber}>pending</span>}
                {(p._count?.conversations ?? 0) > 0 && <span className="aa-badge" style={styles.badgeBlue}>{p._count!.conversations} conv</span>}
                {p.isAdmin && <span className="aa-badge" style={styles.badgeGray}>admin</span>}
              </div>
            </div>
          ))}
        </div>

        {selected && view.kind !== 'person' && (
          <div key={view.kind === 'compose' ? 'compose' : view.id} style={styles.detail}>
            <div style={styles.backBar}>
              <button onClick={() => { setView({ kind: 'person' }); refreshSelected(); }} style={styles.backBtn}>
                ← {selected.name || selected.email}
              </button>
              <span style={styles.backWhat}>{PANE_LABEL[view.kind]}</span>
            </div>
            {view.kind === 'conversation' ? (
              <Thread key={view.id} id={view.id} showSidebar={false} mailboxes={mailboxes} onChanged={() => {}} />
            ) : view.kind === 'email' ? (
              <EmailView key={view.id} id={view.id} onOpenConversation={openConversation} />
            ) : (
              <Compose mailboxes={mailboxes} initialTo={[selected.email]} onCancel={() => setView({ kind: 'person' })}
                onSent={async (id) => { await refreshSelected(); setView({ kind: 'conversation', id }); }} />
            )}
          </div>
        )}

        {selected && view.kind === 'person' && (
          // keyed so each person opens scrolled to the top
          <div key={selected.id} style={styles.detail}>
            <div style={styles.detailHeader}>
              <div>
                {editing ? (
                  <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Name" style={styles.inputInline} />
                ) : (
                  <h3 style={styles.detailName}>{selected.name ?? <em style={{ color: '#aaa' }}>no name</em>}</h3>
                )}
                <p style={styles.detailEmail}>{selected.email}</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {editing ? (
                  <>
                    <button onClick={saveEdit} style={styles.btnPrimary}>Save</button>
                    <button onClick={() => setEditing(false)} style={styles.btnSm}>Cancel</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => openPane({ kind: 'compose' })} style={styles.btnPrimary}>New email</button>
                    <button onClick={() => setEditing(true)} style={styles.btnSm}>Edit</button>
                  </>
                )}
                <button onClick={() => deletePerson(selected.id)} style={styles.btnDanger}>Delete</button>
              </div>
            </div>

            {editing && (
              <div style={styles.editFields}>
                <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  onBlur={() => setForm((f) => ({ ...f, phone: formatPhone(f.phone) }))}
                  placeholder="Phone, e.g. (123) 456-7890 or +44 20 7946 0958" style={styles.inputInline} />
                <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Notes" style={{ ...styles.inputInline, height: 80, resize: 'vertical' }} />
              </div>
            )}

            {!editing && (
              <div style={styles.meta}>
                {selected.phone && <span style={styles.metaItem}>📞 {formatPhone(selected.phone)}</span>}
                {selected.notes && <p style={styles.notes}>{selected.notes}</p>}
                <span style={styles.metaItem}>Joined {new Date(selected.createdAt).toLocaleDateString()}</span>
              </div>
            )}

            {selected.groupMemberships && selected.groupMemberships.length > 0 && (
              <div style={styles.section}>
                <h4 style={styles.sectionTitle}>Groups</h4>
                <div style={styles.badges}>
                  {selected.groupMemberships.map(({ group }) => <span key={group.id} style={styles.badgeBlue}>{group.name}</span>)}
                </div>
              </div>
            )}

            {!selected.newsletter && (
              <div style={styles.section}>
                <h4 style={styles.sectionTitle}>Newsletter</h4>
                <p style={{ fontSize: '0.85rem', color: '#555' }}>Not subscribed</p>
                <NewsletterInvite personId={selected.id} newsletter={null} lists={selected.listSubscriptions ?? []}
                  onInvited={() => selectPerson(selected)} />
              </div>
            )}

            {selected.newsletter && (
              <div style={styles.section}>
                <h4 style={styles.sectionTitle}>Newsletter</h4>
                <p style={{ fontSize: '0.85rem', color: '#555' }}>
                  {{ confirmed: '✅ Confirmed', pending: '⏳ Awaiting confirmation', unsubscribed: '❌ Unsubscribed' }[subState(selected.newsletter)]}
                  {' · '}{selected.newsletter.sourceSite}
                  {' · '}signed up {new Date(selected.newsletter.subscribedAt).toLocaleDateString()}
                  {selected.newsletter.confirmedAt && selected.newsletter.active && <> · confirmed {new Date(selected.newsletter.confirmedAt).toLocaleDateString()}</>}
                  {selected.newsletter.unsubscribedAt && !selected.newsletter.active && <> · left {new Date(selected.newsletter.unsubscribedAt).toLocaleDateString()}</>}
                </p>
                {selected.listSubscriptions && selected.listSubscriptions.length > 0 && (
                  <div style={styles.badges}>
                    {selected.listSubscriptions.map((ls) => (
                      <span key={ls.list.key}
                        style={!ls.active ? styles.badgeGray : ls.confirmedAt ? styles.badgeGreen : styles.badgeAmber}>
                        {ls.list.name}{!ls.active ? ' (left)' : ls.confirmedAt ? '' : ' (pending)'}
                      </span>
                    ))}
                  </div>
                )}
                <NewsletterInvite personId={selected.id} newsletter={selected.newsletter}
                  lists={selected.listSubscriptions ?? []} onInvited={() => selectPerson(selected)} />
              </div>
            )}

            {selected.outboundEmails && selected.outboundEmails.length > 0 && (
              <div style={styles.section}>
                <h4 style={styles.sectionTitle}>Emails sent ({selected.outboundEmails.length})</h4>
                {selected.outboundEmails.map((e) => (
                  <button key={e.id} onClick={() => setView({ kind: 'email', id: e.id })}
                    className="aa-pick" style={styles.emailRow} title="View this email">
                    <span style={{ flex: 1, minWidth: 0 }}>{e.subject}</span>
                    <span style={styles.emailStatus}>{e.status.toLowerCase()}</span>
                    <span style={styles.msgDate}>{new Date(e.createdAt).toLocaleDateString()}</span>
                  </button>
                ))}
              </div>
            )}

            {selected.conversations && selected.conversations.length > 0 && (
              <div style={styles.section}>
                <h4 style={styles.sectionTitle}>Conversations ({selected.conversations.length})</h4>
                {selected.conversations.map((c) => (
                  <button key={c.id} onClick={() => openConversation(c.id)}
                    className="aa-pick" style={styles.msgItem} title="Open this conversation">
                    <div style={styles.msgSubject}>{conversationTitle(c)}</div>
                    <div style={styles.msgDate}>
                      {c.status.toLowerCase()} · last activity {new Date(c.lastMessageAt).toLocaleDateString()}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // Fixed-height page (like the Inbox) so the list and the detail pane scroll on their own
  wrap: { display: 'flex', flexDirection: 'column', height: 'calc(100vh - 4rem)' },
  toolbar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexShrink: 0 },
  heading: { fontSize: '1.1rem', fontWeight: 600 },
  count: { fontSize: '0.85rem', fontWeight: 400, color: '#888', marginLeft: 6 },
  layout: { display: 'flex', gap: '1.25rem', alignItems: 'flex-start', flex: 1, minHeight: 0 },
  list: { flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, maxHeight: '100%', overflowY: 'auto', paddingRight: 4 },
  listNarrow: { maxWidth: 320 },
  card: { background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, padding: '0.85rem 1rem', cursor: 'pointer' },
  backBar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid #f0f0f0', paddingBottom: '0.6rem', marginBottom: '0.9rem' },
  backBtn: { background: 'white', border: '1px solid #ddd', borderRadius: 4, padding: '0.35rem 0.8rem', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' },
  backWhat: { fontSize: '0.72rem', color: '#999', textTransform: 'uppercase', letterSpacing: '0.05em' },
  cardName: { fontWeight: 500, fontSize: '0.9rem', marginBottom: 2 },
  cardEmail: { fontSize: '0.82rem', color: '#666', marginBottom: 6 },
  badges: { display: 'flex', gap: 4, flexWrap: 'wrap' },
  badgeGreen: { background: '#e8efe8', color: '#2d4a2d', borderRadius: 3, fontSize: '0.68rem', fontWeight: 600, padding: '1px 6px' },
  search: { border: '1px solid #ddd', borderRadius: 4, padding: '0.4rem 0.65rem', fontSize: '0.85rem', fontFamily: 'inherit', width: 260 },
  badgeAmber: { background: '#fdf3e0', color: '#8a5a00', borderRadius: 3, fontSize: '0.68rem', fontWeight: 600, padding: '1px 6px' },
  emailRow: { display: 'flex', gap: 10, alignItems: 'baseline', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', borderBottom: '1px solid #f5f5f5', fontSize: '0.84rem', fontFamily: 'inherit', padding: '0.4rem 0.3rem', cursor: 'pointer' },
  emailStatus: { fontSize: '0.72rem', color: '#777', whiteSpace: 'nowrap' },
  badgeBlue: { background: '#e8f0f8', color: '#2850a0', borderRadius: 3, fontSize: '0.68rem', fontWeight: 600, padding: '1px 6px' },
  badgeGray: { background: '#eee', color: '#555', borderRadius: 3, fontSize: '0.68rem', fontWeight: 600, padding: '1px 6px' },
  detail: { flex: 2, background: 'white', border: '1px solid #e5e5e5', borderRadius: 6, padding: '1.25rem', minWidth: 0, maxHeight: '100%', overflowY: 'auto' },
  detailHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' },
  detailName: { fontSize: '1rem', fontWeight: 600 },
  detailEmail: { fontSize: '0.85rem', color: '#666', marginTop: 2 },
  meta: { display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: '1rem' },
  metaItem: { fontSize: '0.82rem', color: '#666' },
  notes: { fontSize: '0.85rem', color: '#444', fontStyle: 'italic', background: '#fafafa', padding: '0.5rem 0.75rem', borderRadius: 4, width: '100%' },
  editFields: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: '1rem' },
  inputInline: { width: '100%', border: '1px solid #ddd', borderRadius: 4, padding: '0.45rem 0.65rem', fontSize: '0.88rem', fontFamily: 'inherit' },
  section: { borderTop: '1px solid #f0f0f0', paddingTop: '1rem', marginTop: '1rem' },
  sectionTitle: { fontSize: '0.8rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#888', marginBottom: '0.6rem' },
  msgItem: { display: 'block', width: '100%', textAlign: 'left', background: '#fafafa', border: 'none', borderRadius: 4, padding: '0.65rem 0.8rem', marginBottom: 8, fontFamily: 'inherit', cursor: 'pointer' },
  msgSubject: { fontWeight: 500, fontSize: '0.88rem', marginBottom: 4 },
  msgBody: { fontSize: '0.84rem', color: '#444', marginBottom: 4 },
  msgDate: { fontSize: '0.75rem', color: '#999' },
  btnSm: { background: 'white', border: '1px solid #ddd', borderRadius: 4, padding: '0.35rem 0.85rem', fontSize: '0.8rem', cursor: 'pointer' },
  btnPrimary: { background: '#2d4a2d', color: 'white', border: 'none', borderRadius: 4, padding: '0.35rem 0.85rem', fontSize: '0.8rem', cursor: 'pointer' },
  btnDanger: { background: 'white', border: '1px solid #e88', color: '#c33', borderRadius: 4, padding: '0.35rem 0.85rem', fontSize: '0.8rem', cursor: 'pointer' },
};
