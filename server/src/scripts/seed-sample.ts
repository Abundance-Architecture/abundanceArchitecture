// src/scripts/seed-sample.ts
// Sample data for Railway PR environments, whose database starts empty: an admin login plus fake people,
// a group, a subscriber and conversations in Inbox / Unrouted / Spam (one HTML email). All addresses are
// @example.test and names start with "Sample", so nothing here can be mistaken for real data.
//
// Runs on every deploy (railway.toml startCommand) and does nothing unless ALL of these hold:
//   - SEED_SAMPLE_DATA=true (set on staging, so PR environments inherit it)
//   - not the production environment
//   - the database has no admin yet (a fresh PR database; staging's copy of prod has one, so it's skipped)
// Admin login: SEED_ADMIN_EMAIL + SEED_ADMIN_PASSWORD. Email is forced to log mode: seeding sends nothing.
// Never fails the deploy: errors are logged and the script exits 0.
//
// Local: SEED_SAMPLE_DATA=true SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… npx tsx server/src/scripts/seed-sample.ts

import { config } from 'dotenv';
config(); // loads .env locally; no-op on Railway where vars are injected
process.env.EMAIL_MODE = 'log'; // read at send time: no notices or acknowledgements leave this script

import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import prisma from '../db';
import { brand } from '../lib/brand';
import * as MailboxService from '../services/MailboxService';
import * as ConversationService from '../services/ConversationService';
import { handleInbound, InboundPayload } from '../services/InboundService';
import { defaultMailbox } from '../lib/email/mailboxes';

const PEOPLE = [
  { name: 'Sample Ada Rivera', email: 'ada.rivera@example.test', tags: ['sample', 'researcher'], phone: '5551234567' },
  { name: 'Sample Ben Okafor', email: 'ben.okafor@example.test', tags: ['sample'] },
  { name: 'Sample Chen Li', email: 'chen.li@example.test', tags: ['sample', 'collaborator'] },
  { name: 'Sample Dana Novak', email: 'dana.novak@example.test', tags: ['sample'] },
];

function skip(reason: string): never {
  console.log(`[seed-sample] skipped: ${reason}`);
  process.exit(0);
}

function inbound(p: Partial<InboundPayload> & Pick<InboundPayload, 'recipient' | 'subject'>): InboundPayload {
  const from = p.from ?? { address: PEOPLE[0].email, name: PEOPLE[0].name };
  return {
    envelopeFrom: from.address, from, replyTo: [], to: [p.recipient], cc: [], text: '', html: null,
    messageId: `<sample-${randomBytes(8).toString('hex')}@example.test>`, inReplyTo: null, references: null, date: null,
    autoSubmitted: null, precedence: null, autoReply: null, attachments: [], ...p,
  };
}

async function main() {
  if (process.env.SEED_SAMPLE_DATA !== 'true') skip('SEED_SAMPLE_DATA is not "true"');
  if ((process.env.RAILWAY_ENVIRONMENT_NAME ?? '').toLowerCase() === 'production') skip('production environment');
  if (await prisma.person.findFirst({ where: { isAdmin: true }, select: { id: true } })) skip('database already has an admin');
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password) skip('set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to seed an admin login');

  await prisma.person.create({
    data: { email, name: 'Sample Admin', isAdmin: true, passwordHash: await bcrypt.hash(password, 12) },
  });
  await MailboxService.init(); // seeds mailboxes from brand.ts (the personal one goes to this admin)
  const box = defaultMailbox();

  const people = [];
  for (const p of PEOPLE) people.push(await prisma.person.create({ data: p }));
  await prisma.newsletterSubscriber.create({
    data: { personId: people[1].id, sourceSite: brand.siteKey, token: randomBytes(24).toString('hex'), confirmedAt: new Date() },
  });
  await prisma.group.create({
    data: {
      sourceSite: brand.siteKey, name: 'Sample reading group', description: 'Fake people for testing',
      members: { create: people.slice(0, 3).map((p) => ({ personId: p.id })) },
    },
  });

  // Contact form inquiry (Inbox, open)
  await ConversationService.createFromContactForm({
    personId: people[3].id, name: PEOPLE[3].name, email: PEOPLE[3].email, subject: 'Contact form: Sample question',
    message: 'Hi — this is a sample contact-form message.\n\nIs there a reading list for the book?',
  });

  // HTML email with a remote image and quoted history (Inbox)
  await handleInbound(inbound({
    recipient: box.address, subject: 'Sample HTML email',
    from: { address: people[0].email, name: people[0].name },
    html: '<div><p>Hello,</p><p>This sample email is <b>HTML only</b>, with <a href="https://example.org/paper">a link</a>, a list:</p>'
      + '<ul><li>first point</li><li>second point</li></ul><p><img src="https://placehold.co/240x80/png" alt="sample image"></p>'
      + '<p>Best,<br>Ada</p></div><div class="gmail_quote"><div class="gmail_attr">On Mon, you wrote:</div>'
      + '<blockquote>An earlier message, quoted.</blockquote></div>',
  }));

  // Plain-text email, then our reply (Waiting)
  const plain = await handleInbound(inbound({
    recipient: box.address, subject: 'Sample plain email',
    from: { address: people[2].email, name: people[2].name },
    text: 'A plain-text sample email.\n\nCould we talk next week?',
  }));
  if (plain.result === 'created') {
    await ConversationService.reply(plain.conversationId, { html: '<p>Happy to — <strong>Tuesday</strong> works.</p>' });
  }

  // Unrouted (no such mailbox) and Spam (blocked sender)
  await handleInbound(inbound({
    recipient: `nobody@${brand.domain}`, subject: 'Sample mail to an address that isn’t a mailbox',
    from: { address: 'stranger@example.test', name: 'Sample Stranger' }, text: 'Lands in Unrouted.',
  }));
  await prisma.senderRule.create({ data: { siteKey: brand.siteKey, pattern: 'spammer@example.test', kind: 'BLOCK' } });
  await handleInbound(inbound({
    recipient: box.address, subject: 'Sample spam: you won!',
    from: { address: 'spammer@example.test', name: 'Sample Spammer' }, text: 'Lands in Spam (blocked sender).',
  }));

  console.log(`[seed-sample] seeded: admin ${email}, ${PEOPLE.length} people, 1 group, 1 subscriber, 5 conversations`);
}

main()
  .catch((err) => { console.error('[seed-sample] failed (deploy continues):', err); })
  .finally(() => prisma.$disconnect().then(() => process.exit(0)));
