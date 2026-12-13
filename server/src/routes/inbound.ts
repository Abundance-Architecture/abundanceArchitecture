// src/routes/inbound.ts
// From the Cloudflare Email Worker (worker/src/index.ts):
//   POST /api/inbound-email        parsed mail
//   POST /api/inbound-email/alert  the Worker's raw backup forward failed
// Authenticated with HMAC-SHA256 over `${timestamp}.${rawBody}` using INBOUND_WEBHOOK_SECRET.
// Mounted with express.raw() before express.json() (signature covers the exact bytes).

import { Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import * as InboundService from '../services/InboundService';
import * as EmailService from '../services/EmailService';

const MAX_SKEW_SECONDS = 5 * 60;
const ALERT_EVERY_MS = 60 * 60 * 1000; // at most one alert email an hour (one app instance)
let lastAlertAt = 0;

function verify(secret: string, timestamp: string, raw: Buffer, signature: string): boolean {
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
  const given = signature.replace(/^sha256=/, '');
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  return timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
}

/** Checks the Worker's signature and parses the JSON body; answers the request itself and returns null on failure. */
function signedJson<T>(req: Request, res: Response): T | null {
  const secret = process.env.INBOUND_WEBHOOK_SECRET;
  if (!secret) {
    console.error('[inbound] INBOUND_WEBHOOK_SECRET not set');
    res.status(503).json({ error: 'Inbound email not configured' });
    return null;
  }
  const timestamp = req.header('x-aa-timestamp') ?? '';
  const signature = req.header('x-aa-signature') ?? '';
  if (!Buffer.isBuffer(req.body) || !/^\d+$/.test(timestamp) || !signature) {
    res.status(400).json({ error: 'Missing signature' });
    return null;
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) {
    res.status(401).json({ error: 'Stale timestamp' });
    return null;
  }
  if (!verify(secret, timestamp, req.body, signature)) {
    console.warn('[inbound] signature mismatch');
    res.status(401).json({ error: 'Invalid signature' });
    return null;
  }
  try {
    return JSON.parse(req.body.toString('utf8')) as T;
  } catch {
    res.status(400).json({ error: 'Invalid JSON' });
    return null;
  }
}

export async function inboundEmailHandler(req: Request, res: Response): Promise<void> {
  const payload = signedJson<InboundService.InboundPayload>(req, res);
  if (!payload) return;
  try {
    res.json(await InboundService.handleInbound(payload));
  } catch (err) {
    console.error('[inbound] processing failed:', err);
    res.status(500).json({ error: 'Processing failed' });
  }
}

interface AlertPayload { type?: unknown; error?: unknown; recipient?: unknown }

export async function inboundAlertHandler(req: Request, res: Response): Promise<void> {
  const alert = signedJson<AlertPayload>(req, res);
  if (!alert) return;
  const error = String(alert.error ?? 'unknown error').slice(0, 500);
  const recipient = String(alert.recipient ?? '').slice(0, 254);
  console.error(`[inbound] Worker alert ${String(alert.type ?? '')}: ${error} (to ${recipient})`);

  if (alert.type === 'forward-failed' && Date.now() - lastAlertAt > ALERT_EVERY_MS) {
    lastAlertAt = Date.now();
    EmailService.notifyAdmin({
      type: 'Alert',
      title: 'Raw backup forward failing',
      rows: [['Error', error], ['Message to', recipient || '(unknown)']],
      body: 'The email Worker couldn’t forward a message to the backup mailbox (FORWARD_TO). The message still '
        + 'reached the app if its POST succeeded. Check that the backup address is a verified destination in '
        + 'Cloudflare → Email Routing → Destination addresses. At most one of these alerts is sent per hour.',
    });
  }
  res.json({ ok: true });
}
