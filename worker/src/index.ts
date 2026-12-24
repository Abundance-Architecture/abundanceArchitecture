// Cloudflare Email Worker — bound to the domain's Email Routing catch-all.
//
// For every inbound message (v2, 2026-12):
//   1. Forward the raw message, unmodified, to FORWARD_TO (backup copy in the admin's mailbox). If that
//      fails, report it to the app (APP_INBOUND_URL + "/alert"), which emails an "[AA Alert]"
//   2. Parse it and POST the parsed JSON to APP_INBOUND_URL, signed with HMAC-SHA256 (INBOUND_WEBHOOK_SECRET).
//      Every address on DOMAIN is posted: the app decides what each address is (mailbox → Inbox, anything
//      else → Unrouted, blocked senders → Spam, dmarc@ → ignored)
//   3. (v3, 2026-12) POST each attachment's bytes to APP_INBOUND_URL + "/attachment" for the message the app just
//      stored; the app keeps them (R2 in production)
//
// Site-specific values live in wrangler.toml [vars], so the same code deploys for every FoA domain.
// Deploy the app before this Worker: older apps reject nothing, but only v2 apps file unknown addresses, and only
// v3 apps answer with the messageId that file posts need.

import PostalMime, { type Address, type Email } from 'postal-mime';

export interface Env {
  APP_INBOUND_URL: string;
  FORWARD_TO: string;
  DOMAIN: string;
  INBOUND_WEBHOOK_SECRET: string; // wrangler secret
}

const MAX_TEXT = 200_000; // chars — keep the POST well under typical body limits
const MAX_HTML = 400_000;
const MAX_LINK_DOMAINS = 50;

function mailbox(addr: Address | undefined): { address: string; name: string | null } | null {
  if (!addr || !addr.address) return null;
  return { address: addr.address.toLowerCase(), name: addr.name || null };
}

function mailboxes(list: Address[] | undefined): string[] {
  return (list ?? []).flatMap((a) => (a.address ? [a.address.toLowerCase()] : []));
}

function isOurDomain(recipient: string, env: Env): boolean {
  return recipient.toLowerCase().split('@')[1] === env.DOMAIN.toLowerCase();
}

function header(email: Email, key: string): string | null {
  return email.headers.find((h) => h.key === key)?.value ?? null;
}

function headers(email: Email, key: string): string[] {
  return email.headers.filter((h) => h.key === key).map((h) => h.value);
}

/** Distinct domains of http(s) links in the body: a cheap phishing signal for the app's spam screening */
function linkDomains(text: string, html: string | null): string[] {
  const found = new Set<string>();
  const re = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi;
  for (const source of [text, html ?? '']) {
    for (const m of source.matchAll(re)) {
      found.add(m[1].toLowerCase());
      if (found.size >= MAX_LINK_DOMAINS) return [...found];
    }
  }
  return [...found];
}

async function postSigned(url: string, payload: unknown, env: Env): Promise<Response> {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = await sign(env.INBOUND_WEBHOOK_SECRET, `${timestamp}.${body}`);
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-aa-timestamp': timestamp,
      'x-aa-signature': `sha256=${signature}`,
    },
    body,
  });
}

async function sign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function byteLength(content: ArrayBuffer | Uint8Array | string): number {
  if (typeof content === 'string') return content.length;
  return content.byteLength;
}

async function postToApp(message: ForwardableEmailMessage, raw: ArrayBuffer, env: Env): Promise<void> {
  const email = await PostalMime.parse(raw);
  const text = (email.text ?? '').slice(0, MAX_TEXT);
  const html = email.html && email.html.length <= MAX_HTML ? email.html : null;
  const payload = {
    recipient: message.to.toLowerCase(),        // envelope recipient (the address that routed here)
    envelopeFrom: message.from.toLowerCase(),
    from: mailbox(email.from),
    replyTo: mailboxes(email.replyTo),
    to: mailboxes(email.to),
    cc: mailboxes(email.cc),
    subject: email.subject ?? '',
    text,
    html,
    messageId: email.messageId ?? null,
    inReplyTo: email.inReplyTo ?? null,
    references: email.references ?? null,
    date: email.date ?? null,
    // Auto-replies / bulk mail are recorded by the app but never reopen threads or notify
    autoSubmitted: header(email, 'auto-submitted'),
    precedence: header(email, 'precedence'),
    autoReply: header(email, 'x-autoreply') ?? header(email, 'x-autorespond'),
    // Every file, embedded pictures included (inline + contentId: shown inside the HTML, not as a download)
    attachments: email.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.mimeType,
      size: byteLength(a.content),
      contentId: cleanCid(a.contentId),
      inline: isInline(a),
    })),
    // Screening signals (v2): SPF/DKIM/DMARC verdicts Cloudflare adds, bulk-mail marker, link domains
    authResults: [...headers(email, 'authentication-results'), ...headers(email, 'arc-authentication-results')].slice(0, 5),
    listUnsubscribe: header(email, 'list-unsubscribe'),
    linkDomains: linkDomains(text, html),
  };

  const res = await postSigned(env.APP_INBOUND_URL, payload, env);
  if (!res.ok) {
    throw new Error(`app responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  // 3. The files, one POST each, once the app says which message they belong to (v3). Apps before v3 return no
  //    messageId, so nothing is sent to them. A failed file is logged; the backup copy still has it
  const result = await res.json().catch(() => null) as { messageId?: unknown } | null;
  const messageId = typeof result?.messageId === 'string' ? result.messageId : null;
  if (!messageId) return;
  for (const a of email.attachments.slice(0, MAX_FILES)) {
    const content = typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
    if (content.byteLength > MAX_FILE_BYTES) {
      console.warn(`skipped ${a.filename ?? 'file'} (${content.byteLength} bytes) for ${message.to}`);
      continue;
    }
    const meta = { messageId, filename: a.filename, contentType: a.mimeType, contentId: cleanCid(a.contentId), inline: isInline(a) };
    try {
      const r = await postFile(`${env.APP_INBOUND_URL}/attachment`, meta, content, env);
      if (!r.ok) console.error(`file post failed (${r.status}) for ${message.to}: ${(await r.text()).slice(0, 200)}`);
    } catch (err) {
      console.error(`file post failed for ${message.to}:`, err instanceof Error ? err.message : err);
    }
  }
}

const MAX_FILES = 40;                     // Workers allow 50 subrequests per message (forward + POST + alert count)
const MAX_FILE_BYTES = 25 * 1024 * 1024;  // the app's limit; Email Routing caps whole messages at 25 MiB anyway

function cleanCid(cid: string | undefined): string | null {
  const c = (cid ?? '').trim().replace(/^<|>$/g, '');
  return c || null;
}

function isInline(a: Email['attachments'][number]): boolean {
  return a.disposition === 'inline' && !!cleanCid(a.contentId);
}

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** One file's raw bytes, signed over `${timestamp}.${meta}.` + bytes (routes/inbound.ts inboundAttachmentHandler) */
async function postFile(url: string, details: unknown, content: Uint8Array, env: Env): Promise<Response> {
  const meta = base64url(JSON.stringify(details));
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = await signBytes(env.INBOUND_WEBHOOK_SECRET, `${timestamp}.${meta}.`, content);
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-aa-timestamp': timestamp,
      'x-aa-signature': `sha256=${signature}`,
      'x-aa-attachment': meta,
    },
    body: content,
  });
}

async function signBytes(secret: string, prefix: string, content: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(prefix);
  const message = new Uint8Array(head.byteLength + content.byteLength);
  message.set(head, 0);
  message.set(content, head.byteLength);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, message);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    // Read the raw bytes once; forward() sends the original message independently
    const raw = await new Response(message.raw).arrayBuffer();

    // 1. Backup copy first — the admin's mailbox always gets the message, whatever happens next.
    //    A failure must never be silent (it went unnoticed for weeks in 2026): report it to the app
    try {
      await message.forward(env.FORWARD_TO);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error('forward failed:', error);
      ctx.waitUntil(
        postSigned(`${env.APP_INBOUND_URL}/alert`, { type: 'forward-failed', error, recipient: message.to.toLowerCase() }, env)
          .then((r) => { if (!r.ok) console.error(`alert post failed: ${r.status}`); })
          .catch((e) => console.error('alert post failed:', e instanceof Error ? e.message : e)),
      );
    }

    // 2. Every address on our domain → parsed POST; the app files it (the forward above means a failure here loses nothing)
    if (isOurDomain(message.to, env)) {
      ctx.waitUntil(
        postToApp(message, raw, env).catch((err) =>
          console.error(`post to app failed for ${message.to}:`, err instanceof Error ? err.message : err),
        ),
      );
    }
  },
};
