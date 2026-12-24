// src/services/InboundService.ts
// Handles parsed inbound mail posted by the Cloudflare Email Worker (worker/src/index.ts).
// Threading, in order of reliability:
//   1. reply+c-<conversationId>@  — Reply-To we set on Inbox replies
//   2. reply+n-<issueId>@         — Reply-To on newsletter issues (one thread per person per issue)
//   3. In-Reply-To / References   — matched against stored RFC Message-IDs
//   4. Same sender + same subject (Re:/Fwd: stripped) within 30 days, not closed
//   5. Otherwise a new EMAIL conversation
// Auto-replies (out-of-office, bulk) never create threads, reopen threads or notify.
//
// Folders (email v2 part 2a): a new thread goes to the Inbox when it was sent to an active mailbox (or a
// reply+ address), to Unrouted when it wasn't, and to Spam when the sender is blocked. Threads keep their folder.
// Only Inbox mail creates People and sends the "[AA Email]" notice.
// Spam filter (part 5): new threads from senders not on the allow/block list go through SpamScreenService.

import {
  ConversationChannel, ConversationFolder, ConversationStatus, MessageDirection, Prisma, SenderRuleKind,
} from '@prisma/client';
import prisma from '../db';
import * as EmailService from './EmailService';
import * as SenderRuleService from './SenderRuleService';
import * as SpamScreenService from './SpamScreenService';
import { upsertPerson } from './PersonService';
import { Screening } from '../lib/email/screening';
import { brand } from '../lib/brand';
import { splitQuotedReply } from '../lib/email/quotes';
import { htmlToText } from '../lib/email/html';
import { defaultMailbox, isIgnoredSystemAddress, mailboxByKey, routeRecipients } from '../lib/email/mailboxes';

export interface InboundPayload {
  recipient: string;
  envelopeFrom: string;
  from: { address: string; name: string | null } | null;
  replyTo: string[];
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  date: string | null;
  autoSubmitted: string | null;
  precedence: string | null;
  autoReply: string | null;
  // Metadata of every file; Worker v3 then uploads the bytes one by one (inline = an image the HTML shows via cid:)
  attachments: { filename: string | null; contentType: string; size: number; contentId?: string | null; inline?: boolean }[];
  // Worker v2 (2026-12): screening signals
  authResults?: string[];        // Authentication-Results / ARC-Authentication-Results headers
  listUnsubscribe?: string | null; // List-Unsubscribe header (bulk mail)
  linkDomains?: string[];        // domains of links in the body
}

export type InboundResult =
  | { result: 'created' | 'appended'; conversationId: string; messageId: string; folder: ConversationFolder }
  | { result: 'duplicate' | 'ignored'; reason: string };

const MAX_LINK_DOMAINS = 50;

/** Extra signals from Worker v2, kept for screening (part 5). Older Workers send none of them. */
function messageMeta(p: InboundPayload, automated: boolean): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  const meta: Record<string, unknown> = {};
  if (automated) meta.automated = true;
  if (p.authResults?.length) meta.authResults = p.authResults.map((s) => String(s).slice(0, 2000)).slice(0, 5);
  if (p.listUnsubscribe) meta.listUnsubscribe = true;
  if (p.linkDomains?.length) meta.linkDomains = p.linkDomains.map((s) => String(s).slice(0, 253)).slice(0, MAX_LINK_DOMAINS);
  return Object.keys(meta).length ? (meta as Prisma.InputJsonValue) : Prisma.JsonNull;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function normalizeId(id: string): string {
  const t = id.trim();
  return t.startsWith('<') ? t : `<${t}>`;
}

function baseSubject(subject: string): string {
  return subject.replace(/^(\s*(re|fw|fwd|aw)\s*(\[\d+\])?\s*:\s*)+/i, '').trim().toLowerCase();
}

function isAutomated(p: InboundPayload): boolean {
  if (p.autoSubmitted && p.autoSubmitted.trim().toLowerCase() !== 'no') return true;
  if (p.precedence && /bulk|list|junk|auto_reply/i.test(p.precedence)) return true;
  return !!p.autoReply;
}

async function findThread(p: InboundPayload, fromEmail: string): Promise<{ id: string } | null> {
  const recipientLocal = p.recipient.split('@')[0];

  const conv = recipientLocal.match(/^reply\+c-([a-z0-9]+)$/i);
  if (conv) {
    const found = await prisma.conversation.findUnique({ where: { id: conv[1] }, select: { id: true } });
    if (found) return found;
  }

  const ids = [p.inReplyTo, ...(p.references ?? '').split(/\s+/)]
    .filter((x): x is string => !!x && x.trim().length > 2)
    .map(normalizeId);
  if (ids.length) {
    const msg = await prisma.message.findFirst({
      where: { messageIdHeader: { in: ids } },
      orderBy: { createdAt: 'desc' },
      select: { conversationId: true },
    });
    if (msg) return { id: msg.conversationId };
  }

  const subject = baseSubject(p.subject);
  if (subject) {
    const candidates = await prisma.conversation.findMany({
      where: {
        status: { not: ConversationStatus.CLOSED },
        lastMessageAt: { gte: new Date(Date.now() - THIRTY_DAYS_MS) },
        OR: [
          { person: { email: fromEmail } },
          // Unrouted / Spam threads have no Person yet: match the sender on their messages
          { personId: null, messages: { some: { direction: MessageDirection.INBOUND, fromEmail } } },
        ],
      },
      orderBy: { lastMessageAt: 'desc' },
      take: 20,
      select: { id: true, subject: true },
    });
    const match = candidates.find((c) => baseSubject(c.subject) === subject);
    if (match) return { id: match.id };
  }
  return null;
}

export async function handleInbound(p: InboundPayload): Promise<InboundResult> {
  const fromEmail = (p.from?.address ?? p.envelopeFrom).toLowerCase();
  const fromName = p.from?.name?.trim() || null;

  // Mail from our own domain (e.g. a notice looping back) never becomes a conversation
  if (fromEmail.endsWith(`@${brand.domain}`)) return { result: 'ignored', reason: 'own domain' };
  if (isIgnoredSystemAddress(p.recipient)) {
    console.log(`[inbound] ${p.recipient.split('@')[0]}@ report recorded as a count only (raw copy in the backup mailbox)`);
    return { result: 'ignored', reason: 'system address' };
  }

  const messageIdHeader = p.messageId ? normalizeId(p.messageId) : null;
  if (messageIdHeader && (await prisma.message.findUnique({ where: { messageIdHeader }, select: { id: true } }))) {
    return { result: 'duplicate', reason: 'message already recorded' };
  }

  const automated = isAutomated(p);
  const newsletter = p.recipient.split('@')[0].match(/^reply\+n-([a-z0-9]+)$/i);
  const fullText = p.text.trim() || (p.html ? htmlToText(p.html) : '');
  // Keep only what the sender newly wrote; the quoted history is stored separately
  const { visible: text, quoted: quotedText } = splitQuotedReply(fullText);
  const subject = p.subject.trim() || '(no subject)';

  let conversationId: string | null = null;
  let channel: ConversationChannel = ConversationChannel.EMAIL;
  let issue: { id: string; subject: string } | null = null;

  if (newsletter) {
    if (automated) return { result: 'ignored', reason: 'auto-reply to newsletter' };
    issue = await prisma.newsletterIssue.findUnique({ where: { id: newsletter[1] }, select: { id: true, subject: true } });
    channel = ConversationChannel.NEWSLETTER_REPLY;
    if (issue) {
      const existing = await prisma.conversation.findFirst({
        where: { newsletterIssueId: issue.id, person: { email: fromEmail } },
        select: { id: true },
      });
      conversationId = existing?.id ?? null;
    }
  } else {
    conversationId = (await findThread(p, fromEmail))?.id ?? null;
  }

  if (!conversationId && automated) return { result: 'ignored', reason: 'auto-reply with no thread' };

  const created = !conversationId;
  let folder: ConversationFolder;

  if (conversationId) {
    // Threads keep their folder: mail in a conversation we're part of is trusted
    folder = (await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { folder: true } })).folder;
  } else {
    // New thread: which mailbox, if any, then the sender rules
    const ours = p.recipient.split('@')[0].startsWith('reply+');
    const box = routeRecipients([p.recipient, ...p.to, ...p.cc]) ?? (ours || issue ? defaultMailbox() : null);
    const route: ConversationFolder = box ? ConversationFolder.INBOX : ConversationFolder.UNROUTED;
    const rule = await SenderRuleService.match(fromEmail);
    let screening: Screening;
    if (rule) {
      // The allow/block list beats the filter
      folder = rule.kind === SenderRuleKind.BLOCK ? ConversationFolder.SPAM : route;
      screening = { verdict: rule.kind === SenderRuleKind.BLOCK ? 'spam' : 'legit', reason: `${rule.kind === SenderRuleKind.BLOCK ? 'Blocked' : 'Allowed'} sender (${rule.pattern})`, layer: 'rules', route, at: new Date().toISOString() };
    } else {
      ({ folder, screening } = await SpamScreenService.screen({
        route,
        routeReason: box ? `Sent to ${box.address}` : `${p.recipient} isn’t a mailbox`,
        recipient: p.recipient.toLowerCase(),
        fromEmail, fromName, subject,
        text: fullText,
        authResults: p.authResults ?? [],
        linkDomains: p.linkDomains ?? [],
        bulk: !!p.listUnsubscribe,
        attachments: p.attachments,
      }));
    }

    const conv = await prisma.conversation.create({
      data: {
        sourceSite: brand.siteKey,
        subject,
        channel,
        newsletterIssueId: issue?.id ?? null,
        status: ConversationStatus.OPEN,
        unread: true,
        mailbox: (box ?? defaultMailbox()).key, // Unrouted mail sits under the default until it's moved
        folder,
        recipient: p.recipient.toLowerCase(),
        screening: screening as unknown as Prisma.InputJsonValue,
      },
    });
    conversationId = conv.id;
  }

  // People are created only for Inbox mail: spam and stray mail must not fill People
  if (folder === ConversationFolder.INBOX) {
    const person = await upsertPerson(fromEmail, fromName ?? undefined);
    await prisma.conversation.updateMany({ where: { id: conversationId, personId: null }, data: { personId: person.id } });
  }

  const stored = await prisma.message.create({
    select: { id: true },
    data: {
      conversationId,
      direction: MessageDirection.INBOUND,
      fromEmail,
      fromName,
      toEmail: p.recipient,
      toEmails: p.to.map((a) => a.toLowerCase()),
      ccEmails: p.cc.map((a) => a.toLowerCase()), // kept so Reply defaults to reply-all
      subject,
      text,
      quotedText,
      html: p.html,
      messageIdHeader,
      inReplyTo: p.inReplyTo,
      references: p.references,
      attachments: p.attachments.length ? p.attachments : Prisma.JsonNull,
      meta: messageMeta(p, automated),
    },
  });

  // Auto-replies are recorded quietly; real mail (re)opens the thread and notifies
  const updated = await prisma.conversation.update({
    where: { id: conversationId },
    data: automated
      ? { lastMessageAt: new Date() }
      : { status: ConversationStatus.OPEN, unread: true, lastMessageAt: new Date() },
    select: { mailbox: true },
  });

  // Notices only for the Inbox; Unrouted gets a daily digest (jobs/inboundMaintenance), Spam never notifies
  if (!automated && folder === ConversationFolder.INBOX) {
    const who = fromName ? `${fromName} <${fromEmail}>` : fromEmail;
    const box = mailboxByKey(updated.mailbox);
    EmailService.notifyAdmin({
      type: issue || newsletter ? 'Newsletter Reply' : 'Email',
      title: issue ? `${issue.subject} — ${fromName ?? fromEmail}` : `${subject} — ${fromName ?? fromEmail}`,
      rows: [
        ['From', who],
        ['Mailbox', box.address],
        ['To', p.recipient],
        ...(p.attachments.length ? ([['Attachments', p.attachments.map((a) => a.filename ?? 'unnamed').join(', ')]] as [string, string][]) : []),
      ],
      body: text.slice(0, 4000),
    }, { replyTo: fromEmail, to: box.notifyEmail });
  }

  console.log(`[inbound] ${created ? 'new' : 'appended'} ${channel.toLowerCase()} in ${folder.toLowerCase()} from ${EmailService.maskEmail(fromEmail)}${automated ? ' (auto)' : ''}`);
  // messageId: the Worker uploads this message's files against it (POST /api/inbound-email/attachment, part 4)
  return { result: created ? 'created' : 'appended', conversationId, messageId: stored.id, folder };
}
