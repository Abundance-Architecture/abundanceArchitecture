// src/services/MailboxService.ts
// Mailboxes (hello@, karl@, …) live in the `mailbox` table, scoped to brand.siteKey. This service seeds them
// on a fresh database, validates admin changes and keeps the in-memory cache in lib/email/mailboxes.ts current.
//
// Rules (docs/wip/email-v2.md §2):
//  - Exactly one default mailbox: the site address. Its address follows EMAIL_FROM; it can't be switched off.
//  - A key (the local part) is fixed once created: conversations store it.
//  - One PERSONAL mailbox per owner. Many SHARED ones. AUTOMATED isn't built yet.
//  - Mailboxes are switched off, never deleted, so old conversations keep their mailbox.

import { MailboxKind, Prisma } from '@prisma/client';
import prisma from '../db';
import { brand } from '../lib/brand';
import { MailboxRow, allMailboxes, setMailboxCache } from '../lib/email/mailboxes';
import { cleanComposedHtml, isBlankHtml, looksLikeHtml } from '../lib/email/html';
import { signatureToHtml } from '../lib/email/reply';

export class MailboxError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
/** Addresses the system uses or that mail standards reserve */
const RESERVED_KEYS = new Set([
  'reply', 'notify', 'dmarc', 'postmaster', 'abuse', 'noreply', 'no-reply', 'mailer-daemon', 'bounce', 'bounces',
]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_SIGNATURE = 4000; // HTML from the rich editor (older signatures are plain text with [text](url) links)
const MAX_NAME = 80;

const SELECT = {
  id: true, key: true, kind: true, name: true, ownerId: true, signature: true,
  notifyEmail: true, isDefault: true, active: true,
} satisfies Prisma.MailboxSelect;

async function reload(): Promise<void> {
  const rows: MailboxRow[] = await prisma.mailbox.findMany({
    where: { siteKey: brand.siteKey },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    select: SELECT,
  });
  setMailboxCache(rows);
}

/** Legacy per-mailbox signature settings, saved before mailboxes moved to the database */
async function legacySignature(key: string, isFirst: boolean): Promise<string | null> {
  const row = await prisma.setting.findUnique({
    where: { siteKey_key: { siteKey: brand.siteKey, key: isFirst ? 'inbox.signature' : `inbox.signature.${key}` } },
  });
  return row?.value.trim() ? row.value : null;
}

/** Startup: seed from brand.mailboxes when this site has none, then load the cache. Run before listening. */
export async function init(): Promise<void> {
  const count = await prisma.mailbox.count({ where: { siteKey: brand.siteKey } });
  if (count === 0) {
    const owner = await prisma.person.findFirst({ where: { isAdmin: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    for (const [i, seed] of brand.mailboxes.entries()) {
      const personal = seed.personal && !!owner;
      if (seed.personal && !owner) console.warn(`[mailboxes] no admin yet: ${seed.key}@ seeded as Shared (make it Personal in Settings → Mailboxes)`);
      await prisma.mailbox.create({
        data: {
          siteKey: brand.siteKey,
          key: seed.key,
          name: seed.name,
          kind: personal ? MailboxKind.PERSONAL : MailboxKind.SHARED,
          ownerId: personal ? owner!.id : null,
          signature: (await legacySignature(seed.key, i === 0)) ?? seed.signature,
          isDefault: i === 0,
        },
      });
    }
    console.log(`[mailboxes] seeded ${brand.mailboxes.length} from brand.ts`);
  }
  await reload();
  // Self-heal: a site with no default (e.g. rows edited by hand) gets its oldest active mailbox as default
  if (!allMailboxes().some((m) => m.isDefault)) {
    const first = await prisma.mailbox.findFirst({ where: { siteKey: brand.siteKey, active: true }, orderBy: { createdAt: 'asc' } });
    if (first) {
      await prisma.mailbox.update({ where: { id: first.id }, data: { isDefault: true } });
      await reload();
    }
  }
}

// ─── Admin ────────────────────────────────────────────────────────────────────

/** Every mailbox with its owner and conversation counts. */
export async function list() {
  const [rows, counts] = await Promise.all([
    prisma.mailbox.findMany({
      where: { siteKey: brand.siteKey },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      include: { owner: { select: { id: true, name: true, email: true } } },
    }),
    prisma.conversation.groupBy({ by: ['mailbox'], _count: { _all: true } }),
  ]);
  const addresses = new Map(allMailboxes().map((m) => [m.id, m.address]));
  return rows.map((r) => ({
    ...r,
    signature: signatureToHtml(r.signature), // for the rich editor; older plain-text signatures convert here
    address: addresses.get(r.id) ?? `${r.key}@${brand.domain}`,
    conversations: counts.find((c) => c.mailbox === r.key)?._count._all ?? 0,
  }));
}

/** Admins who can own a personal mailbox (until accounts exist, that's the admin logins). */
export async function ownerChoices() {
  return prisma.person.findMany({
    where: { isAdmin: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, email: true },
  });
}

export interface MailboxInput {
  key?: unknown;
  kind?: unknown;
  name?: unknown;
  ownerId?: unknown;
  signature?: unknown;
  notifyEmail?: unknown;
  active?: unknown;
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new MailboxError(`${label} must be text`);
  const v = value.replace(/\r\n/g, '\n').trim();
  if (v.length > max) throw new MailboxError(`${label} must be ${max} characters or fewer`);
  return v;
}

/** Signatures are saved as clean HTML; plain text (with [text](url) links) is still accepted. */
function cleanSignature(value: unknown): string {
  const sig = text(value, 'Signature', MAX_SIGNATURE);
  if (!looksLikeHtml(sig)) return sig;
  return isBlankHtml(sig) ? '' : cleanComposedHtml(sig);
}

function cleanName(value: unknown): string {
  const name = text(value, 'Name', MAX_NAME).replace(/\s+/g, ' ');
  if (!name) throw new MailboxError('Name is required');
  if (/[<>"]/.test(name)) throw new MailboxError('Name can’t contain < > or "');
  return name;
}

function cleanNotify(value: unknown): string | null {
  if (value === null) return null;
  const v = text(value, 'Notify address', 254).toLowerCase();
  if (!v) return null;
  if (!EMAIL_PATTERN.test(v)) throw new MailboxError('Notify address isn’t a valid email address');
  return v;
}

function cleanKind(value: unknown): MailboxKind {
  if (value === MailboxKind.SHARED || value === MailboxKind.PERSONAL) return value;
  if (value === MailboxKind.AUTOMATED) throw new MailboxError('Automated mailboxes aren’t available yet');
  throw new MailboxError('Kind must be Shared or Personal');
}

async function cleanOwner(kind: MailboxKind, ownerId: unknown, exceptId?: string): Promise<string | null> {
  if (kind !== MailboxKind.PERSONAL) return null;
  if (typeof ownerId !== 'string' || !ownerId) throw new MailboxError('A personal mailbox needs an owner');
  const owner = await prisma.person.findUnique({ where: { id: ownerId }, select: { isAdmin: true } });
  if (!owner?.isAdmin) throw new MailboxError('The owner must be an admin');
  const other = await prisma.mailbox.findFirst({
    where: { siteKey: brand.siteKey, kind: MailboxKind.PERSONAL, ownerId, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { key: true },
  });
  if (other) throw new MailboxError(`That person already has a personal mailbox (${other.key}@)`);
  return ownerId;
}

export async function create(input: MailboxInput) {
  const key = text(input.key ?? '', 'Address', 64).toLowerCase();
  if (!KEY_PATTERN.test(key)) {
    throw new MailboxError('Address: use lowercase letters, numbers, dots, dashes or underscores, starting and ending with a letter or number');
  }
  if (RESERVED_KEYS.has(key) || key.startsWith('reply+')) throw new MailboxError(`${key}@ is reserved`);
  if (await prisma.mailbox.findUnique({ where: { siteKey_key: { siteKey: brand.siteKey, key } } })) {
    throw new MailboxError(`${key}@ already exists`, 409);
  }
  const kind = cleanKind(input.kind ?? MailboxKind.SHARED);
  const row = await prisma.mailbox.create({
    data: {
      siteKey: brand.siteKey,
      key,
      kind,
      name: cleanName(input.name),
      ownerId: await cleanOwner(kind, input.ownerId),
      signature: input.signature === undefined ? '' : cleanSignature(input.signature),
      notifyEmail: input.notifyEmail === undefined ? null : cleanNotify(input.notifyEmail),
    },
  });
  await reload();
  return row;
}

/** Updates a mailbox. The key is fixed; the default mailbox stays SHARED-or-as-is and can't be switched off. */
export async function update(id: string, input: MailboxInput) {
  const current = await prisma.mailbox.findFirst({ where: { id, siteKey: brand.siteKey } });
  if (!current) throw new MailboxError('Mailbox not found', 404);
  if (input.key !== undefined && input.key !== current.key) {
    throw new MailboxError('An address can’t be changed once created: add a new mailbox and switch this one off');
  }

  const data: Prisma.MailboxUpdateInput = {};
  if (input.name !== undefined) data.name = cleanName(input.name);
  if (input.signature !== undefined) data.signature = cleanSignature(input.signature);
  if (input.notifyEmail !== undefined) data.notifyEmail = cleanNotify(input.notifyEmail);

  const kind = input.kind === undefined ? current.kind : cleanKind(input.kind);
  if (input.kind !== undefined || input.ownerId !== undefined) {
    if (current.isDefault && kind !== MailboxKind.SHARED) throw new MailboxError('The site mailbox must stay Shared');
    data.kind = kind;
    const ownerId = await cleanOwner(kind, input.ownerId ?? current.ownerId, id);
    data.owner = ownerId ? { connect: { id: ownerId } } : { disconnect: true };
  }

  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean') throw new MailboxError('Active must be true or false');
    if (current.isDefault && !input.active) throw new MailboxError('The site mailbox can’t be switched off');
    data.active = input.active;
  }

  const row = await prisma.mailbox.update({ where: { id }, data });
  await reload();
  return row;
}
