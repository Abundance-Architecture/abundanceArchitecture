// src/jobs/inboundMaintenance.ts
// Daily, for inbound mail outside the Inbox (email v2 part 2a):
//   - "[AA Unrouted]" digest: messages received in the last 24 h at addresses that aren't mailboxes (none if empty)
//   - purge: Unrouted and Spam conversations untouched for 30 days are deleted (raw copies stay in the backup
//     mailbox), with their stored files
//   - Compose/Reply uploads never sent are removed after a day (part 4)
// Single app instance per environment, so node-cron in-process is enough (as for the newsletter queue).

import cron from 'node-cron';
import { ConversationFolder, MessageDirection } from '@prisma/client';
import prisma from '../db';
import * as EmailService from '../services/EmailService';
import * as AttachmentService from '../services/AttachmentService';

const DAY_MS = 24 * 60 * 60 * 1000;
export const PURGE_AFTER_DAYS = 30;

export async function sendUnroutedDigest(now = new Date()): Promise<number> {
  const messages = await prisma.message.findMany({
    where: {
      direction: MessageDirection.INBOUND,
      createdAt: { gte: new Date(now.getTime() - DAY_MS) },
      conversation: { folder: ConversationFolder.UNROUTED },
    },
    select: { toEmail: true, fromEmail: true },
  });
  if (!messages.length) return 0;

  const byAddress = new Map<string, number>();
  for (const m of messages) byAddress.set(m.toEmail, (byAddress.get(m.toEmail) ?? 0) + 1);
  const rows = [...byAddress.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
    .map(([address, n]) => [address, `${n} message${n === 1 ? '' : 's'}`] as [string, string]);

  EmailService.notifyAdmin({
    type: 'Unrouted',
    title: `${messages.length} message${messages.length === 1 ? '' : 's'} to ${byAddress.size} unknown address${byAddress.size === 1 ? '' : 'es'}`,
    rows,
    body: 'These were sent to addresses that aren’t mailboxes. Find them in Admin → Inbox → Unrouted, where you can '
      + `create a mailbox from an address or move a message to the Inbox. Unrouted mail is deleted after ${PURGE_AFTER_DAYS} days.`,
  });
  return messages.length;
}

export async function purgeOldFolders(now = new Date()): Promise<number> {
  const old = await prisma.conversation.findMany({
    where: {
      folder: { in: [ConversationFolder.UNROUTED, ConversationFolder.SPAM] },
      lastMessageAt: { lt: new Date(now.getTime() - PURGE_AFTER_DAYS * DAY_MS) },
    },
    select: { id: true },
  });
  if (!old.length) return 0;
  const ids = old.map((c) => c.id);
  // Stored files first: the rows go with the conversations (cascade), the bytes in storage wouldn't
  await AttachmentService.deleteFilesOfConversations(ids);
  const { count } = await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
  if (count) console.log(`[inbound] purged ${count} Unrouted/Spam conversation${count === 1 ? '' : 's'} older than ${PURGE_AFTER_DAYS} days`);
  return count;
}

export function startInboundMaintenance(): void {
  // 14:00 UTC = morning in the US
  cron.schedule('0 14 * * *', () => {
    sendUnroutedDigest().catch((err) => console.error('[inbound] unrouted digest failed:', err));
    purgeOldFolders().catch((err) => console.error('[inbound] purge failed:', err));
    AttachmentService.purgeStalePending()
      .then((n) => { if (n) console.log(`[attachments] removed ${n} unsent upload${n === 1 ? '' : 's'}`); })
      .catch((err) => console.error('[attachments] unsent-upload cleanup failed:', err));
  }, { timezone: 'UTC' });
}
