// src/services/ConversationService.ts
// Help-desk style conversations: contact-form inquiries, inbound email (B2), newsletter replies (B2),
// and threads started from admin. Statuses: OPEN (needs a response) → WAITING (we replied) → CLOSED.

import {
  ConversationChannel, ConversationFolder, ConversationStatus, EmailKind, MessageDirection, Prisma, SenderRuleKind,
} from '@prisma/client';
import prisma from '../db';
import * as EmailService from './EmailService';
import * as SenderRuleService from './SenderRuleService';
import * as AttachmentService from './AttachmentService';
import * as SpamScreenService from './SpamScreenService';
import { upsertPerson } from './PersonService';
import { groupExists } from './GroupService';
import { getSetting } from './SettingsService';
import { bodyToHtml, renderReply, replySubject } from '../lib/email/reply';
import { PreparedHtml, htmlToText, prepareInboundHtml } from '../lib/email/html';
import { emailFromAddress } from '../lib/email/config';
import {
  Mailbox, allMailboxes, defaultMailbox, isActiveMailboxKey, isMailboxKey, mailboxByKey, mailboxForRecipient, sendingMailbox,
} from '../lib/email/mailboxes';
import { brand } from '../lib/brand';

export class ConversationError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Reply-To that routes a reply back into this conversation (catch-all → Worker, B2) */
export function conversationReplyTo(conversationId: string): string {
  return `reply+c-${conversationId}@${brand.domain}`;
}

// ─── Creating conversations ───────────────────────────────────────────────────

export interface ContactFormInput {
  personId: string;
  name: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
}

export async function createFromContactForm(input: ContactFormInput) {
  return prisma.conversation.create({
    data: {
      sourceSite: brand.siteKey,
      personId: input.personId,
      subject: input.subject,
      channel: ConversationChannel.CONTACT_FORM,
      status: ConversationStatus.OPEN,
      unread: true,
      messages: {
        create: {
          direction: MessageDirection.INBOUND,
          fromEmail: input.email,
          fromName: input.name,
          toEmail: emailFromAddress(),
          subject: input.subject,
          text: input.message,
          meta: input.phone ? { phone: input.phone } : Prisma.JsonNull,
        },
      },
    },
  });
}

// ─── Listing & search ─────────────────────────────────────────────────────────

export type StatusFilter = 'open' | 'waiting' | 'closed' | 'all';

const STATUS_BY_FILTER: Record<Exclude<StatusFilter, 'all'>, ConversationStatus> = {
  open: ConversationStatus.OPEN,
  waiting: ConversationStatus.WAITING,
  closed: ConversationStatus.CLOSED,
};

/** Full-text over subject + message bodies (Postgres), plus substring match on names/addresses. */
async function searchIds(q: string): Promise<string[]> {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT c.id
    FROM conversation c
    LEFT JOIN message m ON m.conversation_id = c.id
    LEFT JOIN person p ON p.id = c.person_id
    WHERE to_tsvector('english', coalesce(c.title, '') || ' ' || c.subject || ' ' || coalesce(m.text, '')) @@ websearch_to_tsquery('english', ${q})
       OR c.subject ILIKE ${like} OR c.title ILIKE ${like}
       OR (m.direction = 'INBOUND' AND (m.from_email ILIKE ${like} OR m.from_name ILIKE ${like}))
       OR (m.direction = 'OUTBOUND' AND array_to_string(m.to_emails || m.cc_emails || m.bcc_emails, ' ') ILIKE ${like})  -- our own address never matches
       OR (m.direction = 'INBOUND' AND array_to_string(m.cc_emails, ' ') ILIKE ${like})
       OR p.email ILIKE ${like} OR p.name ILIKE ${like}
    LIMIT 500`;
  return rows.map((r) => r.id);
}

export type FolderFilter = 'inbox' | 'unrouted' | 'spam';
export const FOLDER_BY_FILTER: Record<FolderFilter, ConversationFolder> = {
  inbox: ConversationFolder.INBOX,
  unrouted: ConversationFolder.UNROUTED,
  spam: ConversationFolder.SPAM,
};

export async function listConversations(filter: StatusFilter, q?: string, mailbox?: string, folder: FolderFilter = 'inbox') {
  const where: Prisma.ConversationWhereInput = { folder: FOLDER_BY_FILTER[folder] };
  if (filter !== 'all') where.status = STATUS_BY_FILTER[filter];
  if (folder === 'inbox' && isMailboxKey(mailbox)) where.mailbox = mailbox;
  if (q?.trim()) where.id = { in: await searchIds(q.trim()) };

  const rows = await prisma.conversation.findMany({
    where,
    orderBy: { lastMessageAt: 'desc' },
    take: 200,
    include: {
      person: { select: { id: true, name: true, email: true } },
      group: { select: { id: true, name: true } },
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { direction: true, text: true, fromName: true, fromEmail: true },
      },
      _count: { select: { messages: true } },
    },
  });
  return rows.map(({ messages, _count, ...c }) => ({
    ...c,
    messageCount: _count.messages,
    last: messages[0]
      ? { ...messages[0], text: messages[0].text.replace(/\s+/g, ' ').slice(0, 160) }
      : null,
  }));
}

/**
 * Inbox status counts across all mailboxes (the nav badge), or for one mailbox when given; plus how many
 * conversations sit in Unrouted and Spam (for their tabs).
 */
export async function summary(mailbox?: string) {
  const scope: Prisma.ConversationWhereInput = {
    folder: ConversationFolder.INBOX,
    ...(isMailboxKey(mailbox) ? { mailbox } : {}),
  };
  const [groups, unread, folders] = await Promise.all([
    prisma.conversation.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
    prisma.conversation.count({ where: { ...scope, unread: true, status: { not: ConversationStatus.CLOSED } } }),
    prisma.conversation.groupBy({
      by: ['folder'], where: { folder: { not: ConversationFolder.INBOX } }, _count: { _all: true },
    }),
  ]);
  const n = (s: ConversationStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
  const f = (x: ConversationFolder) => folders.find((g) => g.folder === x)?._count._all ?? 0;
  return {
    open: n(ConversationStatus.OPEN), waiting: n(ConversationStatus.WAITING), closed: n(ConversationStatus.CLOSED), unread,
    unrouted: f(ConversationFolder.UNROUTED), spam: f(ConversationFolder.SPAM),
  };
}

/** The mailbox Compose sends from when none is picked: the `inbox.defaultFrom` setting. */
export async function composeDefaultMailbox(): Promise<Mailbox> {
  const key = await getSetting('inbox.defaultFrom');
  return isActiveMailboxKey(key) ? mailboxByKey(key) : defaultMailbox();
}

/**
 * Mailboxes for the Inbox UI, with open counts: every active one (Compose From + filter), plus switched-off
 * ones that still hold conversations (filter only; `active: false`).
 */
export async function listMailboxes() {
  const [byMailbox, open, composeDefault] = await Promise.all([
    prisma.conversation.groupBy({ by: ['mailbox'], where: { folder: ConversationFolder.INBOX }, _count: { _all: true } }),
    prisma.conversation.groupBy({
      by: ['mailbox'],
      where: { status: ConversationStatus.OPEN, folder: ConversationFolder.INBOX },
      _count: { _all: true },
    }),
    composeDefaultMailbox(),
  ]);
  return allMailboxes()
    .filter((m) => m.active || byMailbox.some((g) => g.mailbox === m.key))
    .map(({ key, address, name, personal, active }) => ({
      key, address, name, personal, active,
      isDefault: key === composeDefault.key,
      open: open.find((g) => g.mailbox === key)?._count._all ?? 0,
    }));
}

// ─── Detail ───────────────────────────────────────────────────────────────────

export async function getConversation(id: string, markRead = true) {
  const conv = await prisma.conversation.findUnique({
    where: { id },
    include: {
      messages: {
        orderBy: { createdAt: 'asc' },
        include: {
          outboundEmail: { select: { status: true, error: true } },
          files: { select: AttachmentService.PUBLIC_SELECT, orderBy: { createdAt: 'asc' } },
        },
      },
      group: { select: { id: true, name: true } },
      person: {
        omit: { passwordHash: true, totpSecret: true },
        include: {
          newsletter: { select: { active: true, confirmedAt: true, unsubscribedAt: true } },
          listSubscriptions: { select: { active: true, confirmedAt: true, unsubscribedAt: true, list: { select: { name: true } } } },
          conversations: {
            where: { id: { not: id } },
            orderBy: { lastMessageAt: 'desc' },
            take: 10,
            select: { id: true, subject: true, title: true, status: true, lastMessageAt: true },
          },
        },
      },
    },
  });
  if (!conv) throw new ConversationError('Conversation not found', 404);
  if (markRead && conv.unread) {
    await prisma.conversation.update({ where: { id }, data: { unread: false } });
    conv.unread = false;
  }
  // Raw HTML stays on the server: the admin fetches a sanitized copy per message (messageHtml)
  const messages = conv.messages.map(({ html, ...m }) => ({ ...m, hasHtml: !!html?.trim() }));
  return { ...conv, messages, replyAll: replyAllDefaults(conv.messages) };
}

/** A message's HTML, sanitized for the admin's sandboxed frame. Remote images and quoted history only on request. */
export async function messageHtml(messageId: string, opts: { images?: boolean; quoted?: boolean }): Promise<PreparedHtml> {
  const m = await prisma.message.findUnique({ where: { id: messageId }, select: { html: true } });
  if (!m) throw new ConversationError('Message not found', 404);
  if (!m.html?.trim()) throw new ConversationError('This message has no HTML version', 404);
  return prepareInboundHtml(m.html, { ...opts, inline: await AttachmentService.inlineImages(messageId) });
}

export async function setStatus(id: string, status: ConversationStatus) {
  const conv = await prisma.conversation.findUnique({ where: { id } });
  if (!conv) throw new ConversationError('Conversation not found', 404);
  return prisma.conversation.update({ where: { id }, data: { status } });
}

const MAX_TITLE = 200;

/** Renames a conversation in the Inbox. Empty clears it (the subject shows again). Email subjects are untouched. */
export async function setTitle(id: string, rawTitle: string | null) {
  const title = (rawTitle ?? '').replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TITLE) throw new ConversationError(`Title must be ${MAX_TITLE} characters or fewer`);
  const conv = await prisma.conversation.findUnique({ where: { id }, select: { id: true } });
  if (!conv) throw new ConversationError('Conversation not found', 404);
  return prisma.conversation.update({ where: { id }, data: { title: title || null } });
}

// ─── Folders: Inbox / Unrouted / Spam ─────────────────────────────────────────

/** The first inbound sender of a conversation (whose address Not spam / Mark as spam rule on). */
async function firstSender(id: string) {
  return prisma.message.findFirst({
    where: { conversationId: id, direction: MessageDirection.INBOUND },
    orderBy: { createdAt: 'asc' },
    select: { fromEmail: true, fromName: true },
  });
}

/** Inbox conversations get a Person (deferred for Unrouted / Spam so stray mail doesn't fill People). */
async function ensurePerson(id: string) {
  const conv = await prisma.conversation.findUnique({ where: { id }, select: { personId: true } });
  if (!conv || conv.personId) return;
  const sender = await firstSender(id);
  if (!sender) return;
  const person = await upsertPerson(sender.fromEmail, sender.fromName ?? undefined);
  await prisma.conversation.update({ where: { id }, data: { personId: person.id } });
}

/**
 * Mark as spam: the Person that spam created goes again, but only a throwaway one: no other conversations, no
 * email we sent them, no newsletter or list subscription, no group, no notes or tags, not an admin, no mailbox.
 * Anyone we've actually dealt with stays. Not spam recreates them (ensurePerson). Returns true if removed.
 */
async function dropThrowawayPerson(conversationId: string): Promise<boolean> {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { personId: true } });
  if (!conv?.personId) return false;
  const p = await prisma.person.findUnique({
    where: { id: conv.personId },
    select: {
      isAdmin: true, notes: true, tags: true, newsletter: { select: { id: true } },
      _count: { select: { conversations: true, outboundEmails: true, listSubscriptions: true, groupMemberships: true, mailboxes: true } },
    },
  });
  if (!p) return false;
  const c = p._count;
  const throwaway = !p.isAdmin && !p.notes?.trim() && p.tags.length === 0 && !p.newsletter
    && c.conversations === 1 && c.outboundEmails === 0 && c.listSubscriptions === 0 && c.groupMemberships === 0 && c.mailboxes === 0;
  if (!throwaway) return false;
  await prisma.conversation.update({ where: { id: conversationId }, data: { personId: null } });
  await prisma.person.delete({ where: { id: conv.personId } });
  return true;
}

function manualScreening(verdict: 'legit' | 'spam', reason: string, route: ConversationFolder): Prisma.InputJsonValue {
  return { verdict, reason, layer: 'manual', route, at: new Date().toISOString() };
}

/** The folder routing alone gives a conversation now: Inbox if its address is (now) an active mailbox. */
function routeFor(conv: { recipient: string | null; channel: ConversationChannel }): { folder: ConversationFolder; mailbox?: string } {
  if (!conv.recipient || conv.channel !== ConversationChannel.EMAIL) return { folder: ConversationFolder.INBOX };
  if (conv.recipient.split('@')[0].startsWith('reply+')) return { folder: ConversationFolder.INBOX };
  const box = mailboxForRecipient(conv.recipient);
  return box ? { folder: ConversationFolder.INBOX, mailbox: box.key } : { folder: ConversationFolder.UNROUTED };
}

async function findForMove(id: string) {
  const conv = await prisma.conversation.findUnique({
    where: { id }, select: { id: true, folder: true, recipient: true, channel: true },
  });
  if (!conv) throw new ConversationError('Conversation not found', 404);
  return conv;
}

/** Not spam: allow the sender from now on, and put the conversation where its address routes. */
export async function markNotSpam(id: string, adminId?: string) {
  const conv = await findForMove(id);
  const sender = await firstSender(id);
  if (sender) await SenderRuleService.setRule(SenderRuleKind.ALLOW, sender.fromEmail, false, adminId);
  const route = routeFor(conv);
  await prisma.conversation.update({
    where: { id },
    data: {
      folder: route.folder,
      ...(route.mailbox ? { mailbox: route.mailbox } : {}),
      screening: manualScreening('legit', `Marked not spam${sender ? ` (${sender.fromEmail} allowed)` : ''}`, route.folder),
    },
  });
  await SpamScreenService.recordLabel(id, 'legit', adminId);
  if (route.folder === ConversationFolder.INBOX) await ensurePerson(id);
  return getConversation(id, false);
}

/** Mark as spam: block the sender (or their whole domain) from now on and move the conversation to Spam. */
export async function markSpam(id: string, wholeDomain: boolean, adminId?: string) {
  const conv = await findForMove(id);
  const sender = await firstSender(id);
  if (!sender) throw new ConversationError('Only conversations someone sent us can be marked as spam');
  const domain = sender.fromEmail.split('@')[1] ?? '';
  if (wholeDomain && SenderRuleService.isSharedDomain(domain)) {
    throw new ConversationError(`${domain} is used by millions of people, so it can’t be blocked as a whole. Block just this sender instead.`);
  }
  await SpamScreenService.recordLabel(id, 'spam', adminId); // before the screening is overwritten
  const rule = await SenderRuleService.setRule(SenderRuleKind.BLOCK, sender.fromEmail, wholeDomain, adminId);
  // An earlier "Not spam" on this exact address would otherwise beat the new domain block
  if (wholeDomain) await SenderRuleService.removeAllow(sender.fromEmail);
  await prisma.conversation.update({
    where: { id },
    data: {
      folder: ConversationFolder.SPAM,
      screening: manualScreening('spam', `Marked as spam${rule ? ` (${rule.pattern} blocked)` : ''}`, routeFor(conv).folder),
    },
  });
  const personRemoved = await dropThrowawayPerson(id);

  // The block also covers mail already waiting in Unrouted. Inbox conversations stay put: they were accepted,
  // and a block shouldn't quietly pull a real conversation out of the Inbox
  const fromMatch = { messages: { some: { direction: MessageDirection.INBOUND, fromEmail: SenderRuleService.senderFilter(sender.fromEmail, wholeDomain) } } };
  const [swept, leftInInbox] = await Promise.all([
    prisma.conversation.updateMany({
      where: { id: { not: id }, folder: ConversationFolder.UNROUTED, ...fromMatch },
      data: {
        folder: ConversationFolder.SPAM,
        screening: manualScreening('spam', `Blocked sender${rule ? ` (${rule.pattern})` : ''}`, ConversationFolder.UNROUTED),
      },
    }),
    prisma.conversation.count({ where: { id: { not: id }, folder: ConversationFolder.INBOX, ...fromMatch } }),
  ]);
  return { ...(await getConversation(id, false)), alsoMoved: swept.count, leftInInbox, personRemoved };
}

/** Move an Unrouted conversation into the Inbox (under its address's mailbox if there is one now, else the default). */
export async function moveToInbox(id: string) {
  const conv = await findForMove(id);
  const route = routeFor(conv);
  await prisma.conversation.update({
    where: { id },
    data: {
      folder: ConversationFolder.INBOX,
      ...(route.mailbox ? { mailbox: route.mailbox } : {}),
      screening: manualScreening('legit', 'Moved to the Inbox', ConversationFolder.INBOX),
    },
  });
  await ensurePerson(id);
  return getConversation(id, false);
}

/** After a mailbox is created for an Unrouted address: move that address's conversations into it. */
export async function adoptUnrouted(address: string, mailboxKey: string): Promise<number> {
  const rows = await prisma.conversation.findMany({
    where: { folder: ConversationFolder.UNROUTED, recipient: address.toLowerCase() },
    select: { id: true },
  });
  for (const { id } of rows) {
    await prisma.conversation.update({
      where: { id },
      data: {
        folder: ConversationFolder.INBOX,
        mailbox: mailboxKey,
        screening: manualScreening('legit', `Moved into the new ${mailboxKey}@ mailbox`, ConversationFolder.INBOX),
      },
    });
    await ensurePerson(id);
  }
  return rows.length;
}

// ─── Sending ──────────────────────────────────────────────────────────────────

// ─── Recipients ───────────────────────────────────────────────────────────────

export interface RecipientsInput { to?: unknown; cc?: unknown; bcc?: unknown }
export interface Recipients { to: string[]; cc: string[]; bcc: string[] }

const MAX_RECIPIENTS = 50; // Resend's per-email limit across To + CC + BCC

/** A list from the API: an array of strings, or one string separated by commas/semicolons. */
function parseList(v: unknown): string[] {
  const parts = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];
  return parts.flatMap((p) => p.split(/[,;]/));
}

function isOurAddress(address: string): boolean {
  return address.endsWith(`@${brand.domain}`) || allMailboxes().some((m) => m.address === address);
}

/** Validates and de-duplicates To/CC/BCC (an address appears once, in the first list it's in). */
function cleanRecipients(input: RecipientsInput): Recipients {
  const to = EmailService.normalizeAddresses(parseList(input.to));
  const cc = EmailService.normalizeAddresses(parseList(input.cc), to);
  const bcc = EmailService.normalizeAddresses(parseList(input.bcc), [...to, ...cc]);
  const all = [...to, ...cc, ...bcc];
  const invalid = all.filter((a) => !EMAIL_PATTERN.test(a));
  if (invalid.length) throw new ConversationError(`Not a valid email address: ${invalid.join(', ')}`);
  if (to.length === 0) throw new ConversationError('Add at least one To address');
  if (all.length > MAX_RECIPIENTS) throw new ConversationError(`Too many recipients (${all.length}); the limit is ${MAX_RECIPIENTS}`);
  return { to, cc, bcc };
}

async function assertNotSuppressed(r: Recipients) {
  const rows = await prisma.emailSuppression.findMany({
    where: { email: { in: [...r.to, ...r.cc, ...r.bcc] } },
    select: { email: true },
  });
  if (rows.length) {
    throw new ConversationError(
      `Remove ${rows.map((x) => x.email).join(', ')}: on the suppression list (bounced or reported spam), so nothing was sent`,
    );
  }
}

type ThreadMessage = {
  direction: MessageDirection; fromEmail: string; toEmail: string; toEmails: string[]; ccEmails: string[];
};

/**
 * Reply-all defaults from the latest message: answering an inbound email goes To its sender and CCs
 * everyone else it was addressed to (minus our own addresses); following up our own message reuses
 * its To/CC. BCC is never carried forward.
 */
export function replyAllDefaults(messages: ThreadMessage[]): { to: string[]; cc: string[] } {
  const last = messages.at(-1);
  if (!last) return { to: [], cc: [] };
  if (last.direction === MessageDirection.INBOUND) {
    const to = [last.fromEmail.toLowerCase()];
    const cc = EmailService.normalizeAddresses([...last.toEmails, ...last.ccEmails], to).filter((a) => !isOurAddress(a));
    return { to, cc };
  }
  const to = last.toEmails.length ? last.toEmails : [last.toEmail];
  return { to, cc: EmailService.normalizeAddresses(last.ccEmails, to) };
}

/** Every address gets a Person, so participants show up in People and can be added to groups. */
async function upsertRecipients(r: Recipients, firstName?: string) {
  const people = [];
  for (const [i, email] of [...r.to, ...r.cc, ...r.bcc].entries()) {
    people.push(await upsertPerson(email, i === 0 ? firstName : undefined));
  }
  return people;
}

async function sendOutbound(opts: {
  conversationId: string;
  mailbox: Mailbox;
  personId: string | null;
  recipients: Recipients;
  subject: string;
  bodyHtml: string;
  quoted: Parameters<typeof renderReply>[0]['quoted'];
  inReplyTo?: string | null;
  references?: string | null;
  attachmentIds?: string[];
}) {
  const { to, cc, bcc } = opts.recipients;
  const attached = await AttachmentService.filesForSend(opts.attachmentIds);
  const { html, text } = renderReply({ bodyHtml: opts.bodyHtml, signature: opts.mailbox.signature || null, quoted: opts.quoted });
  const headers: Record<string, string> = {};
  if (opts.inReplyTo) headers['In-Reply-To'] = opts.inReplyTo;
  if (opts.references) headers['References'] = opts.references;

  const outbound = await EmailService.send({
    to,
    cc,
    bcc,
    subject: opts.subject,
    html,
    text,
    kind: EmailKind.REPLY,
    personId: opts.personId,
    from: opts.mailbox.from,
    // Personal mailboxes show their real address on Reply; answers thread via In-Reply-To instead
    replyTo: opts.mailbox.personal ? undefined : conversationReplyTo(opts.conversationId),
    headers: Object.keys(headers).length ? headers : undefined,
    conversationId: opts.conversationId,
    attachments: attached.files.length ? attached.files : undefined,
  });
  if (outbound.status === 'FAILED' || outbound.status === 'SUPPRESSED') {
    throw new ConversationError(
      outbound.status === 'SUPPRESSED'
        ? 'A recipient is on the suppression list (bounced or complained) — not sent'
        : `Send failed: ${outbound.error ?? 'unknown error'}`,
      502,
    );
  }

  const message = await prisma.message.create({
    data: {
      conversationId: opts.conversationId,
      direction: MessageDirection.OUTBOUND,
      fromEmail: opts.mailbox.address,
      toEmail: to[0],
      toEmails: to,
      ccEmails: cc,
      bccEmails: bcc,
      subject: opts.subject,
      text: htmlToText(opts.bodyHtml), // what we wrote, without signature or quote (list previews, search)
      html,
      inReplyTo: opts.inReplyTo ?? null,
      references: opts.references ?? null,
      outboundEmailId: outbound.id,
    },
  });
  await AttachmentService.linkToMessage(attached.ids, message.id);
  return message;
}

export interface ReplyInput extends RecipientsInput {
  html?: string;  // rich editor (preferred)
  body?: string;  // plain text
  close?: boolean;
  attachmentIds?: string[]; // uploads from POST /api/inbox/uploads
}

const MAX_BODY_HTML = 200_000;

/** The written message as clean HTML, or a "write something first" error. */
function messageBody(input: { html?: string; body?: string }, emptyError: string): string {
  if ((input.html?.length ?? 0) > MAX_BODY_HTML) throw new ConversationError('That message is too long');
  const bodyHtml = bodyToHtml({ html: input.html, text: input.body });
  if (!htmlToText(bodyHtml)) throw new ConversationError(emptyError);
  return bodyHtml;
}

/** Replies in a thread. To/CC default to reply-all (replyAllDefaults); pass them to override. */
export async function reply(id: string, input: ReplyInput) {
  const bodyHtml = messageBody(input, 'Write a reply first');
  const conv = await prisma.conversation.findUnique({
    where: { id },
    include: { messages: { orderBy: { createdAt: 'asc' } } },
  });
  if (!conv) throw new ConversationError('Conversation not found', 404);

  const defaults = replyAllDefaults(conv.messages);
  const recipients = cleanRecipients({
    to: input.to ?? defaults.to,
    cc: input.cc ?? defaults.cc,
    bcc: input.bcc,
  });
  await assertNotSuppressed(recipients);
  await upsertRecipients(recipients);

  const withIds = conv.messages.filter((m) => m.messageIdHeader);
  const lastIn = [...conv.messages].reverse().find((m) => m.direction === MessageDirection.INBOUND);
  const references = withIds.slice(-10).map((m) => m.messageIdHeader).join(' ') || null;

  await sendOutbound({
    conversationId: id,
    mailbox: sendingMailbox(conv.mailbox), // a switched-off mailbox's threads answer from the default
    personId: conv.personId,
    recipients,
    subject: replySubject(conv.subject),
    bodyHtml,
    quoted: lastIn ? { fromName: lastIn.fromName, fromEmail: lastIn.fromEmail, date: lastIn.createdAt, text: lastIn.text } : null,
    inReplyTo: withIds.at(-1)?.messageIdHeader ?? null,
    references,
    attachmentIds: input.attachmentIds,
  });
  await prisma.conversation.update({
    where: { id },
    data: {
      status: input.close ? ConversationStatus.CLOSED : ConversationStatus.WAITING,
      unread: false,
      lastMessageAt: new Date(),
    },
  });
  // Answering Unrouted or Spam mail means it's real: it joins the Inbox
  if (conv.folder !== ConversationFolder.INBOX) await moveToInbox(id);
  return getConversation(id, false);
}

export interface ComposeInput extends RecipientsInput {
  name?: string;     // name for the first To address, if it's a new Person
  subject?: string;
  html?: string;     // rich editor (preferred)
  body?: string;     // plain text
  from?: string;     // mailbox key; default mailbox when omitted
  groupId?: string;  // set when the recipients came from a Group
  attachmentIds?: string[]; // uploads from POST /api/inbox/uploads
}

export async function compose(input: ComposeInput) {
  const subject = input.subject?.trim() ?? '';
  if (input.from !== undefined && !isActiveMailboxKey(input.from)) throw new ConversationError('Unknown or switched-off From address');
  const recipients = cleanRecipients(input);
  if (!subject) throw new ConversationError('Subject is required');
  const bodyHtml = messageBody(input, 'Write a message first');
  if (input.groupId && !(await groupExists(input.groupId))) throw new ConversationError('Group not found');
  await assertNotSuppressed(recipients);

  const mailbox = input.from ? mailboxByKey(input.from) : await composeDefaultMailbox();
  const [person] = await upsertRecipients(recipients, input.name?.trim() || undefined);
  const conv = await prisma.conversation.create({
    data: {
      sourceSite: brand.siteKey,
      personId: person.id,
      subject,
      channel: ConversationChannel.COMPOSED,
      status: ConversationStatus.WAITING,
      unread: false,
      mailbox: mailbox.key,
      groupId: input.groupId || null,
    },
  });
  try {
    await sendOutbound({ conversationId: conv.id, mailbox, personId: person.id, recipients, subject, bodyHtml, quoted: null, attachmentIds: input.attachmentIds });
  } catch (err) {
    // Don't leave an empty thread behind when the first send fails
    await prisma.conversation.delete({ where: { id: conv.id } });
    throw err;
  }
  return getConversation(conv.id, false);
}

// ─── Webhook hook ─────────────────────────────────────────────────────────────

/** Records Resend's RFC Message-ID on our outbound message so inbound replies can match In-Reply-To (B2). */
export async function recordOutboundMessageId(resendId: string, messageId: string) {
  const outbound = await prisma.outboundEmail.findUnique({ where: { resendId }, select: { id: true } });
  if (!outbound) return;
  const normalized = messageId.startsWith('<') ? messageId : `<${messageId}>`;
  await prisma.message.updateMany({
    where: { outboundEmailId: outbound.id, messageIdHeader: null },
    data: { messageIdHeader: normalized },
  }).catch(() => undefined); // unique clash = already recorded elsewhere; harmless
}
