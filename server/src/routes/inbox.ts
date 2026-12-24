// src/routes/inbox.ts
// Admin Inbox: conversations (list/search/detail), reply, compose, status changes, sanitized message HTML.

import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { ConversationStatus } from '@prisma/client';
import { requireAdmin } from '../middleware/auth';
import * as ConversationService from '../services/ConversationService';
import { ConversationError, FOLDER_BY_FILTER, FolderFilter, StatusFilter } from '../services/ConversationService';
import * as SenderRuleService from '../services/SenderRuleService';
import * as AttachmentService from '../services/AttachmentService';
import { AttachmentError } from '../services/AttachmentService';
import { MAX_OUTBOUND_FILES, MAX_OUTBOUND_TOTAL_BYTES } from '../lib/email/attachments';
import * as storage from '../lib/storage';

const router = Router();
router.use(requireAdmin);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_OUTBOUND_TOTAL_BYTES, files: MAX_OUTBOUND_FILES } });

type Handler<P> = (req: Request<P>, res: Response) => Promise<void>;

function wrap<P = Record<string, string>>(fn: Handler<P>) {
  return (req: Request<P>, res: Response, next: NextFunction) => {
    fn(req, res).catch((err) => {
      if (err instanceof ConversationError || err instanceof AttachmentError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    });
  };
}

const FILTERS: StatusFilter[] = ['open', 'waiting', 'closed', 'all'];
const STATUSES = Object.values(ConversationStatus) as string[];

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

router.get('/summary', wrap(async (req, res) => {
  res.json(await ConversationService.summary(str(req.query.mailbox)));
}));

router.get('/mailboxes', wrap(async (_req, res) => {
  res.json(await ConversationService.listMailboxes());
}));

router.get('/conversations', wrap(async (req, res) => {
  const status = FILTERS.includes(req.query.status as StatusFilter) ? (req.query.status as StatusFilter) : 'open';
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : undefined;
  const folder = (Object.keys(FOLDER_BY_FILTER) as FolderFilter[]).includes(req.query.folder as FolderFilter)
    ? (req.query.folder as FolderFilter) : 'inbox';
  res.json(await ConversationService.listConversations(status, q, str(req.query.mailbox), folder));
}));

// Folders: Not spam / Mark as spam ({ wholeDomain? }) / Move to Inbox
router.post('/conversations/:id/not-spam', wrap<{ id: string }>(async (req, res) => {
  res.json(await ConversationService.markNotSpam(req.params.id, req.admin?.sub));
}));

router.post('/conversations/:id/spam', wrap<{ id: string }>(async (req, res) => {
  const wholeDomain = (req.body as { wholeDomain?: unknown } | undefined)?.wholeDomain === true;
  res.json(await ConversationService.markSpam(req.params.id, wholeDomain, req.admin?.sub));
}));

router.post('/conversations/:id/move-to-inbox', wrap<{ id: string }>(async (req, res) => {
  res.json(await ConversationService.moveToInbox(req.params.id));
}));

// Allow/block list (from Not spam / Mark as spam)
router.get('/sender-rules', wrap(async (_req, res) => {
  res.json(await SenderRuleService.list());
}));

router.delete('/sender-rules/:id', wrap<{ id: string }>(async (req, res) => {
  await SenderRuleService.remove(req.params.id);
  res.status(204).end();
}));

router.post('/conversations', wrap(async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  // to/cc/bcc: arrays of addresses (or one comma-separated string)
  res.status(201).json(await ConversationService.compose({
    to: b.to, cc: b.cc, bcc: b.bcc, name: str(b.name), subject: str(b.subject), html: str(b.html), body: str(b.body),
    from: str(b.from), groupId: str(b.groupId), attachmentIds: ids(b.attachmentIds),
  }));
}));

router.get('/conversations/:id', wrap<{ id: string }>(async (req, res) => {
  res.json(await ConversationService.getConversation(req.params.id));
}));

router.post('/conversations/:id/reply', wrap<{ id: string }>(async (req, res) => {
  // to/cc omitted = reply-all defaults (detail.replyAll); bcc is never defaulted
  const b = (req.body ?? {}) as Record<string, unknown>;
  res.json(await ConversationService.reply(req.params.id, {
    html: str(b.html), body: str(b.body), close: b.close === true, to: b.to, cc: b.cc, bcc: b.bcc,
    attachmentIds: ids(b.attachmentIds),
  }));
}));

// ─── Files (email v2 part 4) ──────────────────────────────────────────────────

// Compose/Reply: upload first (multipart "files"), then send with attachmentIds
router.post('/uploads', (req: Request, res: Response, next: NextFunction) => {
  upload.array('files')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? `Each file must be ${Math.round(MAX_OUTBOUND_TOTAL_BYTES / 1024 / 1024)} MB or smaller`
        : err.code === 'LIMIT_FILE_COUNT' ? `Attach at most ${MAX_OUTBOUND_FILES} files` : err.message;
      res.status(400).json({ error: msg });
      return;
    }
    if (err) { next(err); return; }
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    AttachmentService.uploadPending(files)
      .then((saved) => { res.status(201).json(saved); })
      .catch((e) => {
        if (e instanceof AttachmentError) res.status(e.status).json({ error: e.message });
        else next(e);
      });
  });
});

router.delete('/uploads/:id', wrap<{ id: string }>(async (req, res) => {
  await AttachmentService.deletePending(req.params.id);
  res.status(204).end();
}));

// Download: R2 gives a short-lived link ({ url }) the browser opens; local storage streams the bytes. Always
// "save as" with a neutral type: a file from an email must never render on the admin's origin.
router.get('/attachments/:id/download', wrap<{ id: string }>(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const d = await AttachmentService.download(req.params.id);
  if (d.kind === 'redirect') {
    res.json({ url: d.url });
    return;
  }
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(d.size),
    'Content-Disposition': storage.contentDisposition(d.filename),
    'X-Content-Type-Options': 'nosniff',
  });
  storage.localReadStream(d.storageKey)
    .on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'File not found' }); else res.destroy(); })
    .pipe(res);
}));

// A message's HTML, sanitized for a sandboxed frame. ?images=1 loads remote images; ?quoted=1 keeps the quoted history
router.get('/messages/:id/html', wrap<{ id: string }>(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await ConversationService.messageHtml(req.params.id, {
    images: req.query.images === '1', quoted: req.query.quoted === '1',
  }));
}));

// Body: { status } and/or { title } (title null or "" clears it)
router.patch('/conversations/:id', wrap<{ id: string }>(async (req, res) => {
  const b = (req.body ?? {}) as { status?: unknown; title?: unknown };
  const hasStatus = b.status !== undefined;
  const hasTitle = b.title !== undefined;
  if (!hasStatus && !hasTitle) {
    res.status(400).json({ error: 'Nothing to update' });
    return;
  }
  if (hasStatus && (typeof b.status !== 'string' || !STATUSES.includes(b.status))) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }
  if (hasTitle && b.title !== null && typeof b.title !== 'string') {
    res.status(400).json({ error: 'Title must be text' });
    return;
  }
  let updated;
  if (hasTitle) updated = await ConversationService.setTitle(req.params.id, b.title as string | null);
  if (hasStatus) updated = await ConversationService.setStatus(req.params.id, b.status as ConversationStatus);
  res.json(updated);
}));

export default router;
