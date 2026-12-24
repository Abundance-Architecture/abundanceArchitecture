// src/lib/email/attachments.ts
// Attachment limits and naming (email v2 part 4).
//  - Inbound: Cloudflare Email Routing accepts messages up to 25 MB, so a file can't be bigger than that
//  - Outbound: Resend allows 40 MB per email after base64 (≈ 30 MB raw); we cap the files at 25 MB per email
//  - Resend refuses executable types when SENDING; we block the same list in Compose/Reply

import { randomBytes } from 'crypto';

export const MAX_INBOUND_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_OUTBOUND_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_OUTBOUND_FILES = 20;
/** Inline (cid:) images bigger than this aren't embedded in the HTML view (they stay downloadable) */
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
/** Unsent Compose/Reply uploads older than this are deleted */
export const PENDING_UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Resend's list of extensions it won't send (https://resend.com/docs/knowledge-base/what-attachment-types-are-not-supported)
const BLOCKED_EXTENSIONS = new Set(`adp app asp bas bat cer chm cmd com cpl crt csh der exe fxp gadget hlp hta inf ins isp
its js jse ksh lib lnk mad maf mag mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz msc msh msh1 msh2 mshxml
msh1xml msh2xml msi msp mst ops pcd pif plg prf prg reg scf scr sct shb shs sys ps1 ps1xml ps2 ps2xml psc1 psc2 tmp
url vb vbe vbs vps vsmacros vss vst vsw vxd ws wsc wsf wsh xnk`.split(/\s+/));

export function extensionOf(filename: string): string {
  const m = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

/** Resend won't send these, so Compose/Reply refuse them with a clear message */
export function isBlockedForSending(filename: string): boolean {
  return BLOCKED_EXTENSIONS.has(extensionOf(filename));
}

/** A filename safe to store and show: no path parts, no control characters, not empty, at most 200 chars. */
export function cleanFilename(raw: string | null | undefined, fallback = 'attachment'): string {
  const base = (raw ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean || clean === '.' || clean === '..') return fallback;
  if (clean.length <= 200) return clean;
  const ext = extensionOf(clean);
  return ext && ext.length < 12 ? `${clean.slice(0, 199 - ext.length - 1)}.${ext}` : clean.slice(0, 200);
}

/** Content types are kept for display and downloads; anything odd becomes a generic binary type. */
export function cleanContentType(raw: string | null | undefined): string {
  const t = (raw ?? '').toLowerCase().split(';')[0].trim();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(t) ? t : 'application/octet-stream';
}

/** Content-ID without its angle brackets, as HTML references it (cid:xyz) */
export function cleanContentId(raw: string | null | undefined): string | null {
  const id = (raw ?? '').trim().replace(/^<|>$/g, '').trim();
  return id && id.length <= 250 ? id : null;
}

/** Storage keys: email/<in|out>/<yyyy-mm>/<random>/<filename>. The random part keeps keys unguessable and unique. */
export function storageKeyFor(direction: 'in' | 'out', filename: string, now = new Date()): string {
  const month = now.toISOString().slice(0, 7);
  const safe = filename.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120) || 'file';
  return `email/${direction}/${month}/${randomBytes(12).toString('hex')}/${safe}`;
}
