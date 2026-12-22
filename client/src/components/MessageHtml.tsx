// A message's HTML in the Inbox thread (email v2 part 3).
// The server sanitizes it (GET /api/inbox/messages/:id/html) and wraps it in a document whose CSP blocks scripts
// and every network fetch except remote images the admin asked for. The frame's sandbox has no allow-scripts,
// so nothing in it can run; allow-same-origin is there only so this page can measure its height.

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api';

interface Prepared { html: string; hasQuoted: boolean; remoteImages: number }

export default function MessageHtml({ messageId, onShowText }: { messageId: string; onShowText: () => void }) {
  const [images, setImages] = useState(false);
  const [quoted, setQuoted] = useState(false);
  const [data, setData] = useState<Prepared | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(60);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({ ...(images ? { images: '1' } : {}), ...(quoted ? { quoted: '1' } : {}) });
    apiFetch<Prepared>(`/api/inbox/messages/${messageId}/html${q.size ? `?${q}` : ''}`)
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : 'Could not load the formatted version'); });
    return () => { live = false; };
  }, [messageId, images, quoted]);

  // Size the frame to its content, and keep it sized as images load
  function measure() {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return;
    setHeight(Math.max(40, doc.documentElement.scrollHeight + 2));
  }
  function onLoad() {
    measure();
    const body = frame.current?.contentDocument?.body;
    if (body && typeof ResizeObserver !== 'undefined') new ResizeObserver(measure).observe(body);
  }

  if (error) {
    return <div style={styles.note}>{error} · <button onClick={onShowText} style={styles.link}>show plain text</button></div>;
  }
  if (!data) return <div style={{ ...styles.note, background: 'transparent' }}>Loading…</div>;

  return (
    <div>
      {data.remoteImages > 0 && !images && (
        <div style={styles.note}>
          {data.remoteImages === 1 ? '1 image is' : `${data.remoteImages} images are`} hidden (images can tell the sender you opened it).{' '}
          <button onClick={() => setImages(true)} style={styles.link}>Load images</button>
        </div>
      )}
      <iframe ref={frame} title="Message" srcDoc={data.html} onLoad={onLoad}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        style={{ ...styles.frame, height }} />
      <div style={styles.actions}>
        {data.hasQuoted && (
          <button onClick={() => setQuoted(!quoted)} style={styles.quoteToggle}>
            {quoted ? 'Hide quoted text' : '··· Show quoted text'}
          </button>
        )}
        <button onClick={onShowText} style={styles.link}>Plain text</button>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  frame: { width: '100%', border: 'none', display: 'block', background: 'white' },
  note: { fontSize: '0.75rem', color: '#777', background: '#f7f7f5', borderRadius: 4, padding: '0.3rem 0.55rem', marginBottom: 6 },
  link: { background: 'transparent', border: 'none', color: '#2d4a2d', fontSize: '0.75rem', cursor: 'pointer', padding: 0, textDecoration: 'underline' },
  actions: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 },
  quoteToggle: { background: '#f0f0ec', border: 'none', borderRadius: 3, padding: '0 6px', fontSize: '0.72rem', color: '#666', cursor: 'pointer' },
};
