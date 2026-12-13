import { useEffect, useState } from 'react';
import { apiFetch } from '../api';

interface SentEmail {
  id: string;
  toEmail: string;
  otherRecipients: string[];
  fromEmail: string;
  subject: string;
  kind: string;
  status: string;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  conversationId: string | null;
  newsletterIssue: { id: string; subject: string } | null;
  html: string | null;
  text: string | null;
  contentSource: 'stored' | 'issue' | 'none';
}

const KIND_LABEL: Record<string, string> = {
  SUBSCRIBE_CONFIRM: 'Subscription confirmation',
  UNSUBSCRIBE_CONFIRM: 'Unsubscribe confirmation',
  CONTACT_ACK: 'Contact form acknowledgement',
  ADMIN_NOTIFY: 'Admin notice',
  REPLY: 'Inbox email',
  NEWSLETTER: 'Newsletter',
  NEWSLETTER_TEST: 'Newsletter test',
};

const BAD = ['FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'];

/** A sent email as the recipient saw it, from the send log. */
export default function EmailView({ id, onOpenConversation }: { id: string; onOpenConversation?: (id: string) => void }) {
  const [email, setEmail] = useState<SentEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'html' | 'text'>('html');

  useEffect(() => {
    apiFetch<SentEmail>(`/api/email/outbound/${id}`).then(setEmail).catch((e) => setError(e instanceof Error ? e.message : 'Load failed'));
  }, [id]);

  if (error) return <p style={{ color: '#b22', fontSize: '0.85rem' }}>{error}</p>;
  if (!email) return <p style={{ color: '#888', fontSize: '0.85rem' }}>Loading…</p>;

  const showHtml = mode === 'html' && !!email.html;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <h3 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 6 }}>{email.subject}</h3>
        <div style={styles.meta}>
          <div><span style={styles.label}>From</span>{email.fromEmail}</div>
          <div><span style={styles.label}>To</span>{[email.toEmail, ...email.otherRecipients].join(', ')}</div>
          <div><span style={styles.label}>Type</span>{KIND_LABEL[email.kind] ?? email.kind}</div>
          <div>
            <span style={styles.label}>Status</span>
            <span style={{ color: BAD.includes(email.status) ? '#b22' : '#2d4a2d', fontWeight: 600 }}>{email.status.toLowerCase()}</span>
            {' · '}{new Date(email.sentAt ?? email.createdAt).toLocaleString()}
          </div>
          {email.error && <div style={{ color: '#b22' }}><span style={styles.label}>Error</span>{email.error}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {email.conversationId && onOpenConversation && (
            <button onClick={() => onOpenConversation(email.conversationId!)} style={styles.btnSm}>Open the conversation</button>
          )}
          {email.html && email.text && (
            <button onClick={() => setMode(mode === 'html' ? 'text' : 'html')} style={styles.btnSm}>
              {mode === 'html' ? 'Show plain text' : 'Show formatted'}
            </button>
          )}
        </div>
      </div>

      {email.contentSource === 'issue' && (
        <p style={styles.note}>
          Newsletter copies aren’t stored one by one. This is the issue “{email.newsletterIssue?.subject}” as sent,
          with sample unsubscribe links.
        </p>
      )}
      {email.contentSource === 'none' ? (
        <p style={styles.note}>The content of this email wasn’t saved (emails sent before 13 Dec 2026 only have their details).</p>
      ) : showHtml ? (
        // Our own templates, still sandboxed: no scripts, no same-origin access (so the height is fixed)
        <iframe title="Email content" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={withBlankTargets(email.html!)}
          style={styles.frame} />
      ) : (
        <pre style={styles.text}>{email.text ?? ''}</pre>
      )}
    </div>
  );
}

function withBlankTargets(html: string): string {
  return html.includes('<head>') ? html.replace('<head>', '<head><base target="_blank">') : `<base target="_blank">${html}`;
}

const styles: Record<string, React.CSSProperties> = {
  meta: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: '0.82rem', color: '#444' },
  label: { display: 'inline-block', width: 52, color: '#999', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em' },
  btnSm: { background: 'white', border: '1px solid #ddd', borderRadius: 4, padding: '0.3rem 0.75rem', fontSize: '0.78rem', cursor: 'pointer' },
  note: { fontSize: '0.8rem', color: '#777', background: '#fafafa', borderRadius: 4, padding: '0.5rem 0.7rem' },
  frame: { width: '100%', height: 640, border: '1px solid #eee', borderRadius: 4, background: 'white' },
  text: { whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.85rem', color: '#333', background: '#fafafa', borderRadius: 4, padding: '0.75rem' },
};
