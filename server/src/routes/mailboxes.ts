// src/routes/mailboxes.ts
// Admin: list, add and edit mailboxes (Settings → Mailboxes).

import { Router, Request, Response } from 'express';
import { requireAdmin } from '../middleware/auth';
import * as MailboxService from '../services/MailboxService';
import * as ConversationService from '../services/ConversationService';
import { brand } from '../lib/brand';

const router = Router();
router.use(requireAdmin);

function fail(res: Response, err: unknown, what: string) {
  if (err instanceof MailboxService.MailboxError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(`[mailboxes] ${what} failed:`, err);
  res.status(500).json({ error: 'Server error' });
}

router.get('/', async (_req: Request, res: Response) => {
  const [mailboxes, owners] = await Promise.all([MailboxService.list(), MailboxService.ownerChoices()]);
  res.json({ mailboxes, owners, domain: brand.domain });
});

router.post('/', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as MailboxService.MailboxInput & { adoptUnrouted?: unknown };
    const created = await MailboxService.create(body);
    // "Create mailbox from this address" (Inbox → Unrouted): move that address's conversations into it
    const adopted = body.adoptUnrouted === true
      ? await ConversationService.adoptUnrouted(`${created.key}@${brand.domain}`, created.key)
      : 0;
    res.status(201).json({ ...created, adopted });
  } catch (err) {
    fail(res, err, 'create');
  }
});

router.patch('/:id', async (req: Request<{ id: string }>, res: Response) => {
  try {
    res.json(await MailboxService.update(req.params.id, (req.body ?? {}) as MailboxService.MailboxInput));
  } catch (err) {
    fail(res, err, 'update');
  }
});

export default router;
