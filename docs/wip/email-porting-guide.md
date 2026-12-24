# Email + Newsletter — Porting Guide
*How to bring AA's email and newsletter modules to another site (HealthUnveiled, FreeMarketWatch,
myGalleryWorks, future sites). AA is the reference implementation. Kept current as changes ship; last updated
2026-12-24 (email v2, at the end).*
*Started: 2026-09-25. Feature spec: `docs/wip/email-newsletter.md`.*

---

## Strategy

1. **AA is the reference.** Build and prod-test everything here first
2. **Port by copying** to the second site (likely HealthUnveiled) using this guide. The copy shows which
   parts genuinely vary between sites
3. **Then extract** a shared package (private GitHub package or git dependency), per SHARED_TECH_STACK's
   "extract at 3+ sites" rule

Site-specific values live in **one file**, `server/src/lib/brand.ts`, plus env vars. If you find yourself
editing anything else to rebrand, that's a gap: move it into `brand.ts` and update this guide.

---

## Account / Project Layout (Karl, 2026-09-25)

| Group | Railway | Resend | Notes |
|-------|---------|--------|-------|
| AA family: AA, HealthUnveiled, FreeMarketWatch | **One Railway project**, one service per site | **One dedicated Resend account**, one domain per site | Plan: **shared database** for a single membership / tiered access across sites |
| myGalleryWorks | Separate project (Enterprise Edge) | Separate Resend account | Independent |

Resend free plan = 3 domains, 100/day, 3,000/month. The AA family fits 3 domains; move to **Pro ($20/mo,
10 domains, no daily cap)** when volume or a 4th domain requires it.

### Identity model for the shared database (Karl, 2026-09-29)

One account per person across all AA-family sites. Membership tier decides site and content access, and
the person chooses which newsletters they receive.

| Concept | Scope | Table |
|---|---|---|
| Account | One per person, all sites | `Person` (existing hub) |
| Verified email + email consent | Once per person (double opt-in), not per site | `NewsletterSubscriber` (one row per person: `confirmedAt`, `token`, `active` = receives any newsletter) |
| Newsletter choices | Per person per list (AA, HU, FMW, digest…) | `NewsletterList` + `ListSubscription` (PR C) |
| Membership tier / access | Per person | Future membership feature (not email) |

- Unsubscribe links in an issue remove that **list** only. The manage-preferences page covers the rest, and
  "stop all" sets `NewsletterSubscriber.active = false`
- Consent per list: signing up on one site must not silently add other sites' lists (checkboxes, with the
  current site pre-ticked)
- `OutboundEmail.sourceSite` records which site sent each email (PR C)
- `EmailSuppression` stays **global** (per address). A hard bounce is a property of the address, not the site
- **Open: migrations.** Several services running `prisma migrate deploy` with separate histories against
  one DB will conflict. One service (or a shared schema package) must own the schema. Decide when the
  second site joins the shared DB

---

## Infrastructure Runbook (per domain)

Done for AA 2026-09-24/25. Repeat per site, in this order:

1. **Cloudflare Email Routing:** domain → Email → Email Routing → Onboard domain. Accept the auto-added
   MX (`route1/2/3.mx.cloudflare.net`) and SPF TXT on the root. Verify the destination address (the admin inbox)
   - Catch-all → destination for now. PR B changes it to the Worker
   - Test: email `hello@<domain>` **from a different account** (Gmail hides messages you sent yourself)
2. **Resend domain:** add the **root** domain (not `mail.` — the verified domain decides which addresses can
   send). Use the **Sign in to Cloudflare** (Domain Connect) option. It adds CNAME `send`, CNAME `rsend`, and
   TXT `resend._domainkey`, and touches nothing on the root. Turn **click and open tracking off**
3. **DMARC:** DNS → add TXT `_dmarc` = `v=DMARC1; p=none; rua=mailto:dmarc@<domain>`. After 2–4 weeks of
   clean reports, move to `p=quarantine`
4. **Resend API key:** Sending access, scoped to the domain. Name it `<code>-app`
5. **Turnstile:** Cloudflare → Turnstile → Add widget manually. Hostname = domain (+ `localhost` optional),
   mode **Managed**, pre-clearance off. **Set both keys, or neither**: a secret with no site key rejects every form
6. **Resend webhook:** endpoint `https://<domain>/api/webhooks/resend`, all `email.*` events → signing secret
7. **Cloudflare caching:** Caching → Configuration → Browser Cache TTL → **Respect Existing Headers**.
   Otherwise browsers keep the old `public/js/main.js` for 4h after deploys
8. **Gmail (admin inbox):** filter `from:(@<domain>)` → Never send to Spam, plus labels by `subject:"<CODE> Inquiry"` etc.
   New domains land in spam at first ("similar to messages identified as spam" = reputation, not auth)

Verify DNS from anywhere: `curl -s "https://dns.google/resolve?name=<name>&type=<TYPE>"`.

---

## Code to Copy (as of PR A + follow-ups)

| Path | Notes |
|------|-------|
| `server/src/lib/brand.ts` | **Edit per site**: siteKey, name, code, domain, tagline, senders, colors, fonts, storage key |
| `server/src/lib/email/` | `config.ts`, `layout.ts`, `templates.ts`: brand-driven, copy as-is |
| `server/src/lib/publicPage.ts` | Confirm/unsubscribe page shell, brand-driven |
| `server/src/lib/turnstile.ts` | As-is |
| `server/src/lib/clientIp.ts` | As-is on Railway (reads `X-Real-IP`). **Needed even without email**: fixes per-visitor rate limiting |
| `server/src/services/EmailService.ts`, `EmailWebhookService.ts` | As-is |
| `server/src/services/SubscriberService.ts`, `ContactService.ts` | Merge with the site's existing versions |
| `server/src/routes/subscription.ts`, `webhooks.ts`, `email.ts` | As-is. Contact/subscribe routes: add the Turnstile check |
| `server/src/index.ts` | Webhook route **before** `express.json()`; limiters with `clientIp`; `/api/public-config`; urlencoded for `/confirm` + `/unsubscribe` |
| `server/src/scripts/preview-emails.ts` | Dev tool: real previews via `EMAIL_MODE=redirect` |
| `prisma/schema.prisma` | `NewsletterSubscriber` additions, `OutboundEmail`, `EmailEvent`, `EmailSuppression`, enums |
| `prisma/migrations/*_email_foundation` | Adapt: includes the grandfathering backfill for existing subscribers |
| `public/js/main.js` | Turnstile injection + "check your inbox". Storage key must match `brand.subscribedStorageKey` |
| `client/src/components/AdminEmail.tsx` + nav entry | Admin Email page |
| `server/src/lib/email/newsletter.ts` | Markdown → inline-styled email, plain text, footer + per-recipient links |
| `server/src/services/NewsletterService.ts` | Issues, recipients (mailability rules), preview/test/send, stats |
| `server/src/jobs/newsletterQueue.ts` | Budgeted batch sender; started from `index.ts` after `listen` |
| `server/src/routes/newsletter.ts` | Admin API |
| `server/src/routes/subscription.ts` | Confirm / per-list unsubscribe / preferences pages |
| `prisma/migrations/*_newsletter` | Adapt: seeds the site's default list (`brand.defaultList`) + backfills list subscriptions |
| `client/src/components/AdminNewsletter.tsx` + nav entry | Editor with live preview, test, send, stats |
| `client/src/api.ts` | `apiFetch` surfaces the server's `{ error }` message |

Server dependencies: `resend` (its `webhooks.verify()` covers Svix, so no `svix` package), `marked@^15`
(v16+ is ESM-only and breaks under CommonJS on Node < 20.19), `node-cron`.

**Shared DB note:** the queue job must run in **one** service only, or two services will both drain the
same QUEUED rows. When AA/HU/FMW share a DB, either run the queue in one service, or filter by `sourceSite`.

## Env Vars

See `.env.example` (Email + Turnstile sections): `EMAIL_MODE=live`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`,
`EMAIL_FROM`, `EMAIL_NOTIFY_FROM`, `ADMIN_NOTIFY_EMAIL`, `PUBLIC_BASE_URL`, `TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY`, `EMAIL_DAILY_LIMIT`, `EMAIL_TRANSACTIONAL_RESERVE`. The newsletter postal address is an **admin
setting** (Settings → Newsletter), not an env var. Copy `lib/settings.ts`, `SettingsService`, the settings route and `AdminSettings.tsx`. **Set them before the first deploy with this code**: without `EMAIL_MODE=live`
the site runs in log mode and confirmations never send.

## Production Test Checklist

1. `/api/public-config` returns the site key. A tokenless `POST /api/subscribe` → 403
2. Subscribe (private window) → confirmation email → Confirm → `[CODE Subscriber]` notice
3. Tokened `/unsubscribe?t=…` → Unsubscribe → `[CODE Unsubscribe]` notice → resubscribe works
4. Contact form → acknowledgement + `[CODE Inquiry]` (Reply-To = sender)
5. Admin → Email → Send test email. Rows move `sent` → `delivered` (webhook working)
6. Admin → People: existing subscribers confirmed, new signups pending
7. Railway logs: no `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR`

## Gotchas Found on AA

- **Prisma client location:** `prisma generate` auto-installs `@prisma/client` at the repo root and edits root
  package.json. A stale `server/node_modules/.prisma` placeholder makes types `any`. See SHARED_FEEDBACK
- **Don't use `trust proxy` for rate limiting on Cloudflare → Railway**: X-Forwarded-For holds Cloudflare's IP.
  Use `clientIp()` (X-Real-IP)
- **Page after confirming has no token in its URL.** Test unsubscribe from the emailed link
- **Test with non-admin addresses** (e.g. a personal Gmail) to judge real subscriber deliverability

## Inbox / Conversations (PR B1)

| Path | Notes |
|------|-------|
| `server/src/services/ConversationService.ts` | Create from contact form, list/search (Postgres FTS), detail, reply, compose, status, Message-ID capture |
| `server/src/lib/email/reply.ts` | Personal-style reply email (paragraphs, signature, quoted message) |
| `server/src/routes/inbox.ts` | Admin API `/api/inbox/*` |
| `server/src/routes/contact.ts` | Public POST only; admin endpoints removed |
| `prisma/migrations/*_conversations` | Adapt: converts legacy `contact_message` rows into conversations |
| `client/src/components/AdminInbox.tsx` | Three-pane inbox (list, thread, person sidebar) + Compose |

Settings: `inbox.signature` (Settings → Inbox). Replies use `Reply-To: reply+c-<id>@<domain>`, so the catch-all
must stay pointed at the Worker (B2) for replies to thread.

## Inbound email (PR B2)

| Path | Notes |
|------|-------|
| `worker/` | Cloudflare Email Worker (own package; **not** built by Railway). Site values live in `wrangler.toml [vars]`: `APP_INBOUND_URL`, `FORWARD_TO`, `DOMAIN` (`APP_LOCAL_PARTS` was removed in email v2: mailboxes are in the DB). `wrangler` is pinned to **4.86.0**, the last release that supports Node 20 |
| `server/src/routes/inbound.ts` | `POST /api/inbound-email`, HMAC-SHA256 over `${timestamp}.${body}`, ±5 min |
| `server/src/services/InboundService.ts` | Threading (reply+c → In-Reply-To/References → subject match → new), newsletter replies, auto-reply handling |

**Runbook (per domain):**
1. Generate a secret → Railway `INBOUND_WEBHOOK_SECRET` → deploy the app (the endpoint returns 503 until it's set)
2. `cd worker && npx wrangler login && npx wrangler secret put INBOUND_WEBHOOK_SECRET && npx wrangler deploy`
3. Cloudflare → Email Routing → **Destination addresses**: add + verify `FORWARD_TO` (e.g. `you+aa-raw@…`)
4. **Routing rules**: Catch-all → *Send to a Worker* → the worker. Any specific-address rule (e.g. `hello@`) must
   also point at the Worker, or it bypasses it
5. Test: email `hello@` from an outside account → conversation in admin, `[CODE Email]` notice, raw copy at `FORWARD_TO`.
   Debug with `npx wrangler tail`

## Email v2 (2026-12-13 → 12-24, PRs #33, #34, #38, #39, #41)

Spec and decisions: `docs/wip/email-v2.md`. Port it as one step after B1/B2: the five parts depend on each other.
Order on a new site: app first (migrations + settings), **then** the Worker, then a real-mail test.

| Path | Notes |
|------|-------|
| `server/src/lib/email/mailboxes.ts`, `services/MailboxService.ts`, `routes/mailboxes.ts`, `client/.../AdminMailboxes.tsx` | Mailboxes in the DB (SHARED / PERSONAL / AUTOMATED), cached; Settings → Mailboxes; "Create mailbox" from an Unrouted address. Seed the site's first mailboxes in the `…_mailboxes` migration (adapt the addresses) |
| `services/InboundService.ts` | Routing to a mailbox over envelope + To + Cc; no match → **Unrouted**; folders INBOX / UNROUTED / SPAM; Person created only for Inbox mail |
| `services/SenderRuleService.ts` | Allow / block by address or `@domain` (Not spam / Mark as spam write these) |
| `jobs/inboundMaintenance.ts` | Daily `[CODE Unrouted]` digest; purge of Unrouted/Spam untouched 30 days (deletes their files); stale unsent uploads |
| `routes/inbound.ts` | Also `POST /api/inbound-email/alert` (Worker's raw-forward failure → `[CODE Alert]`, at most hourly) and `POST /api/inbound-email/attachment` (raw bytes, `express.raw` 26 MB, signed over `${ts}.${x-aa-attachment}.` + bytes) |
| `lib/email/html.ts`, `client/.../MessageHtml.tsx`, `EmailView.tsx` | Inbound HTML sanitized server-side (`sanitize-html ~2.17.0`), shown in a sandboxed frame, remote images behind "Load images", `cid:` pictures inlined |
| `client/.../RichEditor.tsx` | TipTap 3 rich compose + HTML signatures (`@tiptap/react`, `starter-kit`, `extensions`, `pm`) |
| `lib/email/attachments.ts`, `services/AttachmentService.ts`, `client/.../Attachments.tsx` | Attachments in and out: limits (25 MB in per file; 25 MB / 20 files out; 5 MB inline), blocked extensions, no downloads while in Spam. Stored via `lib/storage.ts` (R2 on prod, local disk elsewhere). Upload with `multer` |
| `lib/email/screening.ts`, `services/SpamScreenService.ts`, `lib/ai/` | Spam filter for new threads from strangers: DMARC fail + risky files (by name and by content) → Spam; known senders trusted; otherwise an AI check. `lib/ai/emailClassifier.ts` is the provider-neutral interface, `anthropicClassifier.ts` the one implementation (`@anthropic-ai/sdk`). Settings → Spam filter: off / log only / on, model, threshold. Corrections are stored in `spam_label` |
| `server/src/scripts/seed-sample.ts` | Fake sample data for PR environments only (`SEED_SAMPLE_DATA=true`, never production) |
| `scripts/post-part4-fixtures.mjs`, `post-part5-fixtures.mjs` | Signed test emails for PR environments (no real mail reaches them). Read the secret from `railway variables --json` on stdin |
| Migrations | `…_conversation_title_drop_contact_message`, `…_outbound_email_content`, `…_mailboxes`, `…_conversation_folders`, `…_message_attachments`, `…_spam_labels` |

**Worker v3:** posts every address on `DOMAIN` (no local-part list), adds `authResults`, `listUnsubscribe`,
`linkDomains`, then one signed POST per file after the message (max 40 files, 25 MB each). Keeps the raw
backup forward and reports a failure to `/alert`.

**Env vars added:** `ANTHROPIC_API_KEY` (one key per site **and** per environment, from the Claude Console; without
it the AI check is skipped and mail is let through), R2 (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`; production only: without them, as on AA's staging and PR environments, files
go to local disk), `SEED_SAMPLE_DATA`,
`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (non-production only). See `.env.example`.

**Settings to set after the first deploy:** Inbox → Default From; each mailbox's signature; Spam filter →
**Log only** for a week, review, then On.

**Production test (v2):**
1. Mail to an existing mailbox → Inbox; to an unknown address → Unrouted (+ raw copy at `FORWARD_TO`) → Create
   mailbox → reply from it
2. An HTML email with a picture and a PDF → picture shown, PDF downloads; reply with an attachment → received
3. Mark as spam / Not spam stick for the next message from that sender
4. Spam filter in log only: new strangers' threads show a filter note
5. A signed test POST to `/api/inbound-email/alert` → `[CODE Alert]` email (done on AA 2026-12-24)

**Gotchas found on AA (v2):**
- Deploy the Worker only **after** the app that understands its posts is on production
- Files on local disk vanish on every redeploy (PR environments, staging): re-post fixtures; use R2 on production
- A PR environment gets a Railway domain only if its base environment's service has one
- The AI check needs its own key per environment; never copy production's
