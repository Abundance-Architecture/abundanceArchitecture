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

// Inbound mail from strangers with these attached is held in Spam by the filter (part 5): programs and scripts,
// disk images (a common way to smuggle programs past scanners), and Office files that can run macros
const RISKY_PROGRAMS = new Set(`exe scr com bat cmd pif msi msp vbs vbe js jse wsf wsh hta ps1 lnk reg jar cpl iso img vhd
vhdx appx msix application gadget`.split(/\s+/));
const MACRO_OFFICE = new Set('docm dotm xlsm xltm xlam xlsb pptm potm ppam ppsm sldm'.split(' '));

/** Why a file from a stranger is held, by its name alone; null when the name looks fine */
export function riskyByName(filename: string): string | null {
  const ext = extensionOf(filename);
  if (RISKY_PROGRAMS.has(ext)) return 'a program or script';
  if (MACRO_OFFICE.has(ext)) return 'an Office file that can run macros';
  return null;
}

/**
 * Why a file is held, by its first bytes: a program whose name says otherwise (MZ = Windows, ELF = Linux, Mach-O,
 * #! = script), or a password-locked zip (no scanner can see inside). Null when nothing stands out.
 */
export function riskyByContent(filename: string, bytes: Buffer): string | null {
  const ext = extensionOf(filename);
  const named = RISKY_PROGRAMS.has(ext);
  const head = bytes.subarray(0, 4);
  const isProgram = (head[0] === 0x4d && head[1] === 0x5a)                       // MZ
    || head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))                         // ELF
    || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(head.length === 4 ? head.readUInt32BE(0) : 0); // Mach-O
  if (isProgram && !named) return 'a program disguised as another kind of file';
  if (!named && bytes[0] === 0x23 && bytes[1] === 0x21 && !['sh', 'py', 'pl', 'rb', 'txt', ''].includes(ext)) {
    return 'a script disguised as another kind of file';
  }
  // Zip local file header (PK\3\4): bit 0 of the general-purpose flags = encrypted
  if (bytes.length > 8 && bytes.readUInt32LE(0) === 0x04034b50 && (bytes.readUInt16LE(6) & 1) === 1) {
    return 'a password-protected archive';
  }
  return null;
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
