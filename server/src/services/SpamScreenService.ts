// src/services/SpamScreenService.ts
// Spam screening for NEW inbound threads (email v2 part 5). Threads we're part of are never screened, and the
// allow/block list (SenderRuleService) is applied before this by InboundService. Layers, cheapest first; the
// first that decides wins:
//   A. hard signals: failed DMARC; a program or macro file attached (by name)
//   B. trust: a sender we've dealt with (emailed, subscriber, group member, admin) → Inbox, no AI
//   C. AI: first-contact mail only (lib/ai/emailClassifier). Fails open: any error → Inbox, marked
// Mode (Settings → Spam filter): off = routing only; log = record the verdict on the conversation, move
// nothing; on = spam/phishing go to Spam. Files' contents are checked when they arrive (checkArrivedFile).

import { ConversationFolder, MessageDirection, Prisma, SpamLabelKind } from '@prisma/client';
import prisma from '../db';
import { brand } from '../lib/brand';
import { getSetting } from './SettingsService';
import { classifier, classifierConfigured, EmailForScreening, MODELS } from '../lib/ai/emailClassifier';
import { riskyByContent, riskyByName } from '../lib/email/attachments';
import { Screening, isSpamVerdict } from '../lib/email/screening';

export type SpamMode = 'off' | 'log' | 'on';

const AI_TIMEOUT_MS = 8_000;
const MAX_TEXT_CHARS = 6_000;

export async function mode(): Promise<SpamMode> {
  const v = await getSetting('spam.mode');
  return v === 'log' || v === 'on' ? v : 'off';
}

async function model(): Promise<string> {
  const v = await getSetting('spam.model');
  return MODELS.some((m) => m.value === v) ? v! : MODELS[0].value;
}

async function threshold(): Promise<number> {
  const n = Number(await getSetting('spam.threshold'));
  return Number.isFinite(n) && n >= 0.5 && n <= 1 ? n : 0.7;
}

export interface ScreenInput {
  route: ConversationFolder;    // INBOX or UNROUTED, from routing
  routeReason: string;          // e.g. "Sent to karl@…"
  recipient: string;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  text: string;
  authResults: string[];
  linkDomains: string[];
  bulk: boolean;
  attachments: { filename: string | null; contentType: string; size: number; inline?: boolean }[];
}

/** "spf=pass dkim=pass dmarc=fail" from the Authentication-Results headers (first value of each) */
export function authSummary(headers: string[]): string {
  const all = headers.join(' ');
  return ['spf', 'dkim', 'dmarc']
    .map((k) => { const m = all.match(new RegExp(`\\b${k}=([a-z]+)`, 'i')); return m ? `${k}=${m[1].toLowerCase()}` : null; })
    .filter(Boolean).join(' ');
}

/** Someone AA has dealt with: an admin, emailed by us, a subscriber, a group member */
async function knownSender(email: string): Promise<string | null> {
  const p = await prisma.person.findUnique({
    where: { email },
    select: {
      isAdmin: true, newsletter: { select: { active: true } },
      _count: { select: { outboundEmails: true, groupMemberships: true, listSubscriptions: { where: { active: true } } } },
    },
  });
  if (!p) return null;
  if (p.isAdmin) return 'an admin';
  if (p._count.outboundEmails > 0) return 'someone you’ve emailed';
  if (p.newsletter?.active || p._count.listSubscriptions > 0) return 'a subscriber';
  if (p._count.groupMemberships > 0) return 'a group member';
  return null;
}

type Decision = Omit<Screening, 'route' | 'at' | 'logOnly' | 'wouldMove'>;

async function decide(input: ScreenInput): Promise<Decision> {
  // A. Hard signals
  if (/\bdmarc=fail\b/i.test(input.authResults.join(' '))) {
    return { verdict: 'phishing', layer: 'auth', reason: `Failed DMARC: ${input.fromEmail.split('@')[1]} didn’t authorize this sender` };
  }
  for (const a of input.attachments) {
    const why = a.filename ? riskyByName(a.filename) : null;
    if (why) return { verdict: 'phishing', layer: 'files', reason: `${a.filename} is ${why}; held because the sender is new` };
  }

  // B. Trust
  const known = await knownSender(input.fromEmail);
  if (known) return { verdict: 'legit', layer: 'trust', reason: `Known sender (${known})` };

  // C. AI
  if (!classifierConfigured()) return { verdict: 'unscreened', layer: 'error', reason: 'AI check not set up (no API key); let through' };
  const email: EmailForScreening = {
    recipient: input.recipient,
    recipientIsMailbox: input.route === ConversationFolder.INBOX,
    fromName: input.fromName,
    fromEmail: input.fromEmail,
    subject: input.subject,
    text: input.text.slice(0, MAX_TEXT_CHARS),
    authSummary: authSummary(input.authResults),
    linkDomains: input.linkDomains.slice(0, 30),
    attachments: input.attachments.filter((a) => !a.inline).slice(0, 20)
      .map((a) => ({ filename: a.filename ?? 'unnamed', contentType: a.contentType, size: a.size })),
    bulk: input.bulk,
  };
  try {
    const c = await classifier().classify(email, { model: await model(), timeoutMs: AI_TIMEOUT_MS });
    return { verdict: c.verdict, layer: 'ai', reason: c.reason, confidence: Math.round(c.confidence * 100) / 100, model: c.model };
  } catch (err) {
    console.warn('[spam] AI check failed, letting through:', err instanceof Error ? err.message : err);
    return { verdict: 'unscreened', layer: 'error', reason: 'AI check failed; let through' };
  }
}

/** Screens a new thread. Returns where it goes and the screening to store on it. */
export async function screen(input: ScreenInput): Promise<{ folder: ConversationFolder; screening: Screening }> {
  const at = new Date().toISOString();
  const m = await mode();
  if (m === 'off') {
    return { folder: input.route, screening: { verdict: 'unscreened', reason: input.routeReason, layer: 'routing', route: input.route, at } };
  }
  const d = await decide(input);
  // AI verdicts move only when it's sure enough; hard signals always count
  const spam = isSpamVerdict(d.verdict) && (d.layer !== 'ai' || (d.confidence ?? 0) >= (await threshold()));
  const screening: Screening = { ...d, route: input.route, at, ...(m === 'log' ? { logOnly: true, wouldMove: spam } : {}) };
  const folder = spam && m === 'on' ? ConversationFolder.SPAM : input.route;
  console.log(`[spam] ${m === 'log' ? '(log only) ' : ''}${d.layer} → ${d.verdict}${d.confidence !== undefined ? ` ${d.confidence}` : ''}${spam ? (m === 'on' ? ' → Spam' : ' (would move to Spam)') : ''}`);
  return { folder, screening };
}

/**
 * A file just arrived for an inbound message (AttachmentService.storeInbound). If it's a disguised program or a
 * locked archive and the message started a conversation with a stranger, hold the conversation in Spam (log
 * mode: note it). Returns true if the conversation was moved.
 */
export async function checkArrivedFile(messageId: string, filename: string, bytes: Buffer): Promise<boolean> {
  const why = riskyByContent(filename, bytes);
  if (!why) return false;
  const m = await mode();
  if (m === 'off') return false;

  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { conversationId: true, conversation: { select: { folder: true, screening: true } } },
  });
  if (!msg || msg.conversation.folder === ConversationFolder.SPAM) return false;
  const first = await prisma.message.findFirst({
    where: { conversationId: msg.conversationId, direction: MessageDirection.INBOUND },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  });
  const prior = msg.conversation.screening as unknown as Screening | null;
  // Only the message that started the thread, and only if nothing vouched for the sender
  if (first?.id !== messageId || (prior && ['manual', 'trust', 'rules'].includes(prior.layer))) return false;

  const route = prior?.route ?? msg.conversation.folder;
  const screening: Screening = {
    verdict: 'phishing', layer: 'files', reason: `${filename} is ${why}; held because the sender is new`,
    route, at: new Date().toISOString(), ...(m === 'log' ? { logOnly: true, wouldMove: true } : {}),
  };
  await prisma.conversation.update({
    where: { id: msg.conversationId },
    data: { screening: screening as unknown as Prisma.InputJsonValue, ...(m === 'on' ? { folder: ConversationFolder.SPAM } : {}) },
  });
  console.log(`[spam] ${m === 'log' ? '(log only) ' : ''}file check: ${why}${m === 'on' ? ' → Spam' : ''}`);
  return m === 'on';
}

/** Not spam / Mark as spam: keep a labelled example (what the classifier sees + its earlier verdict). */
export async function recordLabel(conversationId: string, label: 'legit' | 'spam', adminId?: string): Promise<void> {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      screening: true, recipient: true,
      messages: {
        where: { direction: MessageDirection.INBOUND }, orderBy: { createdAt: 'asc' }, take: 1,
        select: { fromEmail: true, fromName: true, subject: true, text: true, meta: true, attachments: true },
      },
    },
  });
  const m = conv?.messages[0];
  if (!conv || !m) return;
  const meta = (m.meta ?? {}) as { authResults?: string[]; linkDomains?: string[]; listUnsubscribe?: boolean };
  const features = {
    recipient: conv.recipient, fromEmail: m.fromEmail, fromName: m.fromName, subject: m.subject,
    text: m.text.slice(0, MAX_TEXT_CHARS), authSummary: authSummary(meta.authResults ?? []),
    linkDomains: meta.linkDomains ?? [], bulk: !!meta.listUnsubscribe, attachments: m.attachments,
    previous: conv.screening,
  };
  await prisma.spamLabel.create({
    data: {
      siteKey: brand.siteKey, conversationId, label: label === 'spam' ? SpamLabelKind.SPAM : SpamLabelKind.LEGIT,
      features: features as unknown as Prisma.InputJsonValue, createdById: adminId ?? null,
    },
  });
}
