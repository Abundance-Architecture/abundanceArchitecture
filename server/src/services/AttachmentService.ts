// src/services/AttachmentService.ts
// Files on messages (email v2 part 4). Bytes go to object storage (lib/storage.ts: R2 in production, local disk
// elsewhere); rows in `attachment` link them to messages.
//  - Inbound: the Worker posts each file after the message (POST /api/inbound-email/attachment, signed)
//  - Outbound: Compose/Reply upload first (messageId null), then send() links them to the outbound message
//  - Downloads are admin-only and always "save as a file", never rendered on the admin origin; files on mail in
//    Spam can't be downloaded until it's moved out (Karl, 2026-12-23)
//  - Inline images (cid:) are embedded in the sanitized HTML view as data: URIs

import { ConversationFolder, MessageDirection, Prisma } from '@prisma/client';
import prisma from '../db';
import * as storage from '../lib/storage';
import * as SpamScreenService from './SpamScreenService';
import {
  MAX_INBOUND_FILE_BYTES, MAX_INLINE_IMAGE_BYTES, MAX_OUTBOUND_FILES, MAX_OUTBOUND_TOTAL_BYTES, PENDING_UPLOAD_MAX_AGE_MS,
  cleanContentId, cleanContentType, cleanFilename, isBlockedForSending, storageKeyFor,
} from '../lib/email/attachments';

export class AttachmentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** What the admin sees (never the storage key) */
export const PUBLIC_SELECT = {
  id: true, filename: true, contentType: true, size: true, inline: true, contentId: true,
} satisfies Prisma.AttachmentSelect;

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

// ─── Inbound ──────────────────────────────────────────────────────────────────

export interface InboundFileMeta {
  filename?: string | null;
  contentType?: string | null;
  contentId?: string | null;
  inline?: boolean;
}

/** Stores one file the Worker sent for an inbound message. Repeats (Worker retries) are recognised and skipped. */
export async function storeInbound(messageId: string, meta: InboundFileMeta, bytes: Buffer) {
  if (bytes.length > MAX_INBOUND_FILE_BYTES) throw new AttachmentError('File too large', 413);
  const message = await prisma.message.findUnique({ where: { id: messageId }, select: { direction: true } });
  if (!message || message.direction !== MessageDirection.INBOUND) throw new AttachmentError('Message not found', 404);

  const filename = cleanFilename(meta.filename, meta.inline ? 'image' : 'attachment');
  const contentId = cleanContentId(meta.contentId);
  const existing = await prisma.attachment.findFirst({
    where: { messageId, filename, size: bytes.length, contentId }, select: PUBLIC_SELECT,
  });
  if (existing) return { attachment: existing, duplicate: true };

  const contentType = cleanContentType(meta.contentType);
  const storageKey = storageKeyFor('in', filename);
  await storage.putObject(storageKey, bytes, contentType);
  const attachment = await prisma.attachment.create({
    data: { messageId, filename, contentType, size: bytes.length, contentId, inline: !!meta.inline && !!contentId, storageKey },
    select: PUBLIC_SELECT,
  });
  // Spam filter: a disguised program or locked archive from a stranger holds the conversation (part 5)
  await SpamScreenService.checkArrivedFile(messageId, filename, bytes)
    .catch((err) => console.error('[spam] file check failed:', err instanceof Error ? err.message : err));
  return { attachment, duplicate: false };
}

/** cid → data: URI for a message's inline images (for the sanitized HTML view). Unreadable files are skipped. */
export async function inlineImages(messageId: string): Promise<Map<string, string>> {
  const rows = await prisma.attachment.findMany({
    where: { messageId, contentId: { not: null }, contentType: { startsWith: 'image/' }, size: { lte: MAX_INLINE_IMAGE_BYTES } },
    select: { contentId: true, contentType: true, storageKey: true },
  });
  const map = new Map<string, string>();
  for (const r of rows) {
    try {
      const bytes = await storage.getObject(r.storageKey);
      map.set(r.contentId!.toLowerCase(), `data:${r.contentType};base64,${bytes.toString('base64')}`);
    } catch (err) {
      console.warn(`[attachments] inline image unavailable (${r.storageKey}):`, err instanceof Error ? err.message : err);
    }
  }
  return map;
}

// ─── Downloads ────────────────────────────────────────────────────────────────

export type Download =
  | { kind: 'redirect'; url: string }
  | { kind: 'stream'; filename: string; contentType: string; size: number; storageKey: string };

/** A file for the admin to save. Files on Spam mail are held back until it's moved out. */
export async function download(id: string): Promise<Download> {
  const a = await prisma.attachment.findUnique({
    where: { id },
    include: { message: { select: { conversation: { select: { folder: true } } } } },
  });
  if (!a) throw new AttachmentError('File not found', 404);
  if (a.message?.conversation.folder === ConversationFolder.SPAM) {
    throw new AttachmentError('Files on spam can’t be downloaded. Click Not spam (or move it to the Inbox) first.', 403);
  }
  const url = await storage.downloadUrl(a.storageKey, a.filename, a.contentType);
  if (url) return { kind: 'redirect', url };
  return { kind: 'stream', filename: a.filename, contentType: a.contentType, size: a.size, storageKey: a.storageKey };
}

// ─── Outbound (Compose / Reply) ───────────────────────────────────────────────

export interface UploadedFile { originalname: string; mimetype: string; size: number; buffer: Buffer }

/** Stores files picked in Compose/Reply, not yet attached to anything. */
export async function uploadPending(files: UploadedFile[]) {
  if (!files.length) throw new AttachmentError('No files received');
  const out = [];
  for (const f of files) {
    const filename = cleanFilename(Buffer.from(f.originalname, 'latin1').toString('utf8')); // multer reads names as latin1
    if (isBlockedForSending(filename)) {
      throw new AttachmentError(`${filename}: this type of file can’t be sent by email (programs and scripts are blocked)`);
    }
    if (f.size > MAX_OUTBOUND_TOTAL_BYTES) throw new AttachmentError(`${filename} is ${mb(f.size)}; the limit per email is ${mb(MAX_OUTBOUND_TOTAL_BYTES)}`, 413);
    const contentType = cleanContentType(f.mimetype);
    const storageKey = storageKeyFor('out', filename);
    await storage.putObject(storageKey, f.buffer, contentType);
    out.push(await prisma.attachment.create({
      data: { filename, contentType, size: f.size, storageKey },
      select: PUBLIC_SELECT,
    }));
  }
  return out;
}

/** Removes an upload that hasn't been sent (Compose/Reply ✕). Sent files can't be removed this way. */
export async function deletePending(id: string): Promise<void> {
  const a = await prisma.attachment.findUnique({ where: { id }, select: { messageId: true, storageKey: true } });
  if (!a) return;
  if (a.messageId) throw new AttachmentError('That file was already sent');
  await storage.deleteObject(a.storageKey).catch(() => undefined);
  await prisma.attachment.delete({ where: { id } });
}

export interface ResendFile { filename: string; content: Buffer; contentType: string }

/** Checks a send's uploads (unsent, within the limits) and loads their bytes for Resend. */
export async function filesForSend(ids: string[] | undefined): Promise<{ ids: string[]; files: ResendFile[] }> {
  const unique = [...new Set((ids ?? []).filter((x) => typeof x === 'string' && x))];
  if (!unique.length) return { ids: [], files: [] };
  if (unique.length > MAX_OUTBOUND_FILES) throw new AttachmentError(`Attach at most ${MAX_OUTBOUND_FILES} files`);
  const rows = await prisma.attachment.findMany({ where: { id: { in: unique } } });
  if (rows.length !== unique.length) throw new AttachmentError('An attached file is missing; remove it and attach it again');
  if (rows.some((r) => r.messageId)) throw new AttachmentError('An attached file was already sent with another email; attach it again');
  const total = rows.reduce((n, r) => n + r.size, 0);
  if (total > MAX_OUTBOUND_TOTAL_BYTES) throw new AttachmentError(`Attachments total ${mb(total)}; the limit per email is ${mb(MAX_OUTBOUND_TOTAL_BYTES)}`, 413);
  const files: ResendFile[] = [];
  for (const r of rows) files.push({ filename: r.filename, content: await storage.getObject(r.storageKey), contentType: r.contentType });
  return { ids: unique, files };
}

/** After a successful send: the uploads belong to the outbound message from now on. */
export async function linkToMessage(ids: string[], messageId: string): Promise<void> {
  if (ids.length) await prisma.attachment.updateMany({ where: { id: { in: ids }, messageId: null }, data: { messageId } });
}

// ─── Cleanup ──────────────────────────────────────────────────────────────────

/** Deletes the stored files of these conversations' messages (call BEFORE deleting the conversations). */
export async function deleteFilesOfConversations(conversationIds: string[]): Promise<number> {
  if (!conversationIds.length) return 0;
  const rows = await prisma.attachment.findMany({
    where: { message: { conversationId: { in: conversationIds } } }, select: { storageKey: true },
  });
  for (const r of rows) await storage.deleteObject(r.storageKey).catch(() => undefined);
  return rows.length;
}

/** Compose/Reply uploads that were never sent, older than a day */
export async function purgeStalePending(now = new Date()): Promise<number> {
  const rows = await prisma.attachment.findMany({
    where: { messageId: null, createdAt: { lt: new Date(now.getTime() - PENDING_UPLOAD_MAX_AGE_MS) } },
    select: { id: true, storageKey: true },
  });
  for (const r of rows) await storage.deleteObject(r.storageKey).catch(() => undefined);
  if (rows.length) await prisma.attachment.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  return rows.length;
}
