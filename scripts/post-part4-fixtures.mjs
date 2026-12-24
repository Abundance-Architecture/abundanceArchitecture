// Posts signed email v2 part 4 fixtures (messages + files) to a Railway PR environment, for testing.
// Usage (Git Bash): railway variables -e <pr-env> -s abundanceArchitecture --json | node scripts/post-part4-fixtures.mjs
// Reads the variables JSON on stdin; refuses non-PR hosts; never prints the secret.
import { createHmac } from 'crypto';
import { deflateSync } from 'zlib';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const vars = JSON.parse(input);
const secret = vars.INBOUND_WEBHOOK_SECRET;
const host = vars.RAILWAY_PUBLIC_DOMAIN;
if (!secret || !host || !host.includes('-pr-')) { console.log('missing secret or not a PR host:', host); process.exit(1); }
const BASE = `https://${host}`;
console.log('target:', BASE);
const stamp = new Date().toISOString().slice(5, 16).replace('T', ' ');

// A visible PNG: 160×48 green bar (so the embedded picture is easy to spot)
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => [r, g, b][i % 3])]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const picture = png(160, 48, [45, 74, 45]);
const pdf = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 52>>stream
BT /F1 18 Tf 30 70 Td (Part 4 test PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`);
const notes = Buffer.from('Notes for the meeting – café at 10:00\n');

function postJson(path, payload) {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = createHmac('sha256', secret).update(`${ts}.`).update(Buffer.from(body)).digest('hex');
  return fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aa-timestamp': ts, 'x-aa-signature': `sha256=${sig}` }, body });
}
function postFile(meta, bytes) {
  const m = Buffer.from(JSON.stringify(meta)).toString('base64url');
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = createHmac('sha256', secret).update(`${ts}.${m}.`).update(bytes).digest('hex');
  return fetch(`${BASE}/api/inbound-email/attachment`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-aa-timestamp': ts, 'x-aa-signature': `sha256=${sig}`, 'x-aa-attachment': m }, body: bytes });
}

async function send(label, base, files) {
  const payload = {
    envelopeFrom: base.from.address, replyTo: [], cc: [], inReplyTo: null, references: null, date: null,
    autoSubmitted: null, precedence: null, autoReply: null, authResults: [], listUnsubscribe: null, linkDomains: [],
    messageId: `<part4-${label}-${Date.now()}@example.test>`,
    ...base,
    attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, size: f.bytes.length, contentId: f.contentId ?? null, inline: !!f.inline })),
  };
  const r = await postJson('/api/inbound-email', payload);
  const j = await r.json();
  console.log(`${label}: ${r.status} ${j.result ?? j.error} ${j.folder ?? ''}`);
  if (!j.messageId) return;
  for (const f of files) {
    const fr = await postFile({ messageId: j.messageId, filename: f.filename, contentType: f.contentType, contentId: f.contentId ?? null, inline: !!f.inline }, f.bytes);
    console.log(`  ${f.filename}: ${fr.status}`);
  }
}

await send('inbox', {
  recipient: 'hello@abundancearchitecture.world', to: ['hello@abundancearchitecture.world'],
  from: { address: 'sample.files@example.test', name: 'Sample Files Sender' },
  subject: `Sample: picture, PDF and notes attached (${stamp})`,
  text: 'Hi, here is our logo bar, plus the PDF and my notes.',
  html: '<p>Hi,</p><p>Here is our logo bar, embedded in the message:</p><p><img src="cid:logobar@example.test" alt="green bar" width="160" height="48"></p><p>The PDF and my notes are attached.</p><p>Sam</p>',
}, [
  { filename: 'logo-bar.png', contentType: 'image/png', bytes: picture, contentId: 'logobar@example.test', inline: true },
  { filename: 'Part 4 test.pdf', contentType: 'application/pdf', bytes: pdf },
  { filename: 'Café notes – Dec.txt', contentType: 'text/plain', bytes: notes },
]);

await send('unrouted', {
  recipient: 'files-test@abundancearchitecture.world', to: ['files-test@abundancearchitecture.world'],
  from: { address: 'sample.unrouted@example.test', name: 'Sample Unrouted' },
  subject: `Sample: invoice to an unknown address (${stamp})`,
  text: 'Invoice attached (test).', html: null,
}, [
  { filename: 'invoice.pdf', contentType: 'application/pdf', bytes: pdf },
]);
