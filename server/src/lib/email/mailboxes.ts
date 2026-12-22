// src/lib/email/mailboxes.ts
// Inbox mailboxes: which address a conversation lives in, and how mail from it is sent.
// The `mailbox` table is the source; MailboxService loads it into this cache at startup and after every
// change, so these lookups stay synchronous. (One app instance per environment; an edit made directly in
// the database shows up after the next restart or admin change.)

import type { MailboxKind } from '@prisma/client';
import { brand } from '../brand';
import { emailFromAddress } from './config';

export interface MailboxRow {
  id: string;
  key: string;
  kind: MailboxKind;
  name: string;
  ownerId: string | null;
  signature: string;
  notifyEmail: string | null;
  isDefault: boolean;
  active: boolean;
}

export interface Mailbox extends MailboxRow {
  address: string;   // bare address, e.g. karl@example.com
  from: string;      // From header, e.g. "Karl Zimmer <karl@example.com>"
  personal: boolean; // PERSONAL: no reply+c- Reply-To
}

let cache: Mailbox[] = [];

function build(row: MailboxRow): Mailbox {
  // The default (site) address follows EMAIL_FROM, as before mailboxes moved to the database
  const address = row.isDefault ? emailFromAddress() : `${row.key}@${brand.domain}`;
  return {
    ...row,
    address,
    from: `${row.name.replace(/[<>"]/g, '')} <${address}>`,
    personal: row.kind === 'PERSONAL',
  };
}

/** Called by MailboxService only. */
export function setMailboxCache(rows: MailboxRow[]): void {
  cache = rows.map(build);
}

/** Active mailboxes (Compose From, Inbox filter). */
export function mailboxes(): Mailbox[] {
  return cache.filter((m) => m.active);
}

/** Every mailbox, switched-off ones included (settings, old conversations). */
export function allMailboxes(): Mailbox[] {
  return cache;
}

export function defaultMailbox(): Mailbox {
  const found = cache.find((m) => m.isDefault) ?? cache[0];
  if (!found) throw new Error('No mailboxes loaded: MailboxService.init() must run at startup');
  return found;
}

/** The mailbox for a stored key (switched-off ones included); unknown or missing keys fall back to the default. */
export function mailboxByKey(key: string | null | undefined): Mailbox {
  return cache.find((m) => m.key === key) ?? defaultMailbox();
}

/** Any known mailbox key, active or not (e.g. filtering old conversations). */
export function isMailboxKey(key: unknown): key is string {
  return typeof key === 'string' && cache.some((m) => m.key === key);
}

/** A mailbox you can send from now. */
export function isActiveMailboxKey(key: unknown): key is string {
  return typeof key === 'string' && cache.some((m) => m.key === key && m.active);
}

/** The active mailbox an inbound envelope recipient was addressed to, or null (e.g. reply+…@, unknown). */
export function mailboxForRecipient(recipient: string): Mailbox | null {
  const addr = recipient.trim().toLowerCase();
  const [local, domain] = addr.split('@');
  return mailboxes().find((m) => m.address === addr || (domain === brand.domain && m.key === local)) ?? null;
}

/**
 * The mailbox a new inbound conversation is filed under, from every address the message was sent to
 * (envelope recipient + To + Cc): a PERSONAL mailbox if one is among them, else the first active one, else null.
 * Mail to several of our mailboxes is delivered once per address; the Message-ID check makes it one conversation.
 */
export function routeRecipients(addresses: string[]): Mailbox | null {
  const found = addresses.map(mailboxForRecipient).filter((m): m is Mailbox => !!m);
  return found.find((m) => m.personal) ?? found[0] ?? null;
}

/** Addresses the system receives at that are never conversations (DMARC aggregate reports). Raw copies stay in Gmail */
export function isIgnoredSystemAddress(recipient: string): boolean {
  const [local, domain] = recipient.trim().toLowerCase().split('@');
  return domain === brand.domain && local === 'dmarc';
}

/** The mailbox replies in a conversation go out from: its own, or the default if it's switched off. */
export function sendingMailbox(key: string): Mailbox {
  const m = mailboxByKey(key);
  return m.active ? m : defaultMailbox();
}
