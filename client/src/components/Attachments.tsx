// Files on messages (email v2 part 4): the list under a message, and the Attach picker for Compose and Reply.

import { useRef, useState } from 'react';
import { apiFetch, apiResponse } from '../api';

export interface FileInfo {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  inline: boolean;
  contentId: string | null;
}

// Same limits as the server (lib/email/attachments.ts); the server checks again
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 20;

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function icon(contentType: string): string {
  if (contentType.startsWith('image/')) return '🖼';
  if (contentType === 'application/pdf') return '📄';
  return '📎';
}

/** Saves a file: R2 answers with a short-lived link, local storage with the bytes. */
async function download(file: FileInfo): Promise<void> {
  const res = await apiResponse(`/api/inbox/attachments/${encodeURIComponent(file.id)}/download`);
  if ((res.headers.get('Content-Type') ?? '').includes('application/json')) {
    const { url } = await res.json() as { url: string };
    window.location.assign(url); // the link says "attachment", so the page stays put
    return;
  }
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = file.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
}

/** The files on one message. Pictures shown inside the formatted view aren't listed again (unless shown as text). */
export function MessageFiles({ files, showInline }: { files: FileInfo[]; showInline: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const shown = files.filter((f) => showInline || !f.inline);
  if (!shown.length) return null;

  async function save(f: FileInfo) {
    setBusy(f.id);
    setError(null);
    try {
      await download(f);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {shown.map((f) => (
          <button key={f.id} onClick={() => save(f)} disabled={busy === f.id} style={styles.file}
            title={`Download ${f.filename}`}>
            <span>{icon(f.contentType)}</span>
            <span style={styles.name}>{f.filename}</span>
            <span style={styles.size}>{busy === f.id ? 'downloading…' : fileSize(f.size)}</span>
          </button>
        ))}
      </div>
      {error && <div style={{ fontSize: '0.78rem', color: '#b22', marginTop: 4 }}>{error}</div>}
    </div>
  );
}

/** Attach button + chips. Files upload as soon as they're picked; the parent sends their ids. */
export function AttachmentPicker({ files, onChange, disabled }: {
  files: FileInfo[]; onChange: (files: FileInfo[]) => void; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = files.reduce((n, f) => n + f.size, 0);

  async function pick(list: FileList | null) {
    const picked = list ? [...list] : [];
    if (input.current) input.current.value = '';
    if (!picked.length) return;
    setError(null);
    if (files.length + picked.length > MAX_FILES) { setError(`Attach at most ${MAX_FILES} files`); return; }
    const adding = picked.reduce((n, f) => n + f.size, 0);
    if (total + adding > MAX_TOTAL_BYTES) {
      setError(`That makes ${fileSize(total + adding)}; the limit per email is ${fileSize(MAX_TOTAL_BYTES)}`);
      return;
    }
    const form = new FormData();
    for (const f of picked) form.append('files', f, f.name);
    setUploading(true);
    try {
      const saved = await apiFetch<FileInfo[]>('/api/inbox/uploads', { method: 'POST', body: form });
      onChange([...files, ...saved]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function remove(f: FileInfo) {
    onChange(files.filter((x) => x.id !== f.id));
    apiFetch(`/api/inbox/uploads/${encodeURIComponent(f.id)}`, { method: 'DELETE' }).catch(() => undefined); // tidy-up only
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      <input ref={input} type="file" multiple hidden onChange={(e) => pick(e.target.files)} />
      <button type="button" onClick={() => input.current?.click()} disabled={disabled || uploading} style={styles.attach}
        title={`Attach files (up to ${fileSize(MAX_TOTAL_BYTES)} in all)`}>
        {uploading ? 'Uploading…' : '📎 Attach'}
      </button>
      {files.map((f) => (
        <span key={f.id} style={styles.chip}>
          <span style={styles.name}>{f.filename}</span>
          <span style={styles.size}>{fileSize(f.size)}</span>
          <button type="button" onClick={() => remove(f)} disabled={disabled} style={styles.x} title="Remove">✕</button>
        </span>
      ))}
      {files.length > 1 && <span style={styles.size}>{fileSize(total)} in all</span>}
      {error && <span style={{ fontSize: '0.78rem', color: '#b22' }}>{error}</span>}
    </div>
  );
}

/** Uploads left behind when a draft is abandoned (the server also clears them after a day). */
export function discardUploads(files: FileInfo[]): void {
  for (const f of files) apiFetch(`/api/inbox/uploads/${encodeURIComponent(f.id)}`, { method: 'DELETE' }).catch(() => undefined);
}

const styles: Record<string, React.CSSProperties> = {
  file: {
    display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 320, padding: '0.3rem 0.55rem', fontSize: '0.8rem',
    border: '1px solid #ddd', borderRadius: 4, background: 'white', cursor: 'pointer', fontFamily: 'inherit', color: '#333',
  },
  chip: {
    display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 300, padding: '0.15rem 0.2rem 0.15rem 0.5rem',
    fontSize: '0.78rem', border: '1px solid #ddd', borderRadius: 12, background: '#f6f6f4',
  },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  size: { color: '#888', fontSize: '0.72rem', whiteSpace: 'nowrap' },
  attach: {
    padding: '0.25rem 0.6rem', fontSize: '0.8rem', border: '1px solid #ddd', borderRadius: 4, background: 'white',
    cursor: 'pointer', fontFamily: 'inherit', color: '#444',
  },
  x: { border: 'none', background: 'none', cursor: 'pointer', color: '#888', fontSize: '0.75rem', padding: '0 0.25rem' },
};
