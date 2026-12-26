# CLAUDE.md — Abundance Architecture
*Read this file at the start of every session before doing anything else.*

---

## What This Project Is

AbundanceArchitecture.world is the hub site for a long-term public inquiry into the
structural conditions required for human flourishing. Home of the book *Abundance
Architecture* (in development) and parent site to FreeMarketWatch.world and
HealthUnveiled.world — together the Future of Abundance (FoA) suite.

**GitHub:** https://github.com/kjzimmer/abundanceArchitecture
**Production:** AbundanceArchitecture.world (Railway → Cloudflare)

---

## Current State

**Live:**
- Teaser landing page (`public/index.html`) with subscribe + contact forms
- Newsletter subscriber and contact message persistence (PostgreSQL via Prisma)
- Admin panel at `/admin` — React SPA, DB-backed JWT auth
- People CRM, contact inbox, Cloudflare Zone Analytics in admin panel
- Admin left-nav layout (Module 6) — PR #9, badge fix PR #10. Nav: Analytics · People · Groups · Inbox · Newsletter · Documents · Settings
- Admin Settings (2026-09-30): `Setting` table + registry `server/src/lib/settings.ts` (non-secrets only). People search
- Inbox = help-desk conversations (PR B1): contact form, replies, compose, search; Open/Waiting/Closed
- Shared docs (PRs #23–#25, 2026-10-01): secret-link document shares, admin → Documents, Cloudflare R2
  (`aa-files`), view-only PDF viewer with server-side watermark. Open items (video, images, per-person links)
  in `docs/wip/shared-docs.md`
- Rate limiting on subscribe, contact, and login endpoints
- Email infrastructure (2026-09-24): Cloudflare Email Routing (catch-all → admin's inbox),
  Resend sending domain verified, DMARC `p=none`
- Email foundation (PR #11, 2026-09-24): Resend sending with OutboundEmail log, double opt-in
  with /confirm and /unsubscribe pages, contact acknowledgements, `[AA …]` admin notices, Resend
  delivery webhooks with suppression, Turnstile on both forms, admin Email page. Prod-tested
- Single-user mailboxes (PR #28, 2026-10-08, prod-verified by Karl): `karl@` receives into the admin Inbox and
  sends from it (Compose From picker, per-mailbox signature, mailbox filter). Registry `brand.mailboxes`;
  `Conversation.mailbox`. Worker deployed with `APP_LOCAL_PARTS = "hello,karl"`. Adding a mailbox = brand.ts +
  signature setting + Worker var, deploying the app before the Worker. (Email v2 part 2, on its branch: mailboxes
  move to the `mailbox` table, managed in Settings → Mailboxes; the Worker var stays needed until Worker v2)

**URGENT, in flight: Railway security incident (2026-10-21).** Railway disclosed that customer environment
variables were decrypted; every secret in every Railway project is presumed exposed. Contained 2026-10-22
(outside credentials revoked, databases made private, admin panels locked to Karl's IP); rotation and deploys wait
on Railway builds, then an After Action Review. Start from "Resume here" in `docs/wip/railway-incident-2026-10.md`, which also holds the
post-incident review Karl wants to do.

**In flight:**
- **Email v2 (decided 2026-12-12):** spec `docs/wip/email-v2.md`. Email + newsletter stay core to AA while
  conversations move to the knowledge commons. Five parts: default From + conversation titles → inbound routing
  (Worker passes all mail, mailboxes in DB, Unrouted/Spam) → HTML display + rich compose → attachments in/out →
  AI spam screening. **Part 1 SHIPPED 2026-12-13 (PR #33). Parts 2 + 3 SHIPPED 2026-12-22 (PR #34): mailboxes in
  the DB (Settings → Mailboxes), Unrouted/Spam folders + sender rules, Worker v2 deployed (all addresses reach the
  app), sanitized HTML display, TipTap rich compose + HTML signatures, PR-environment sample seed
  (`scripts/seed-sample.ts`), `public/admin/` no longer committed. Prod-tested by Karl with real mail
  (`knowledgescout@` → Unrouted → Create mailbox → reply). Part 4 (attachments + inline images) SHIPPED
  2026-12-24 (PRs #38 + #39, Worker v3 `102945d9`), real-mail tested by Karl. Part 5 (spam filter: rules, trusted
  senders, an Opus 5.5 check behind a provider-neutral interface, `ANTHROPIC_API_KEY` per environment) SHIPPED
  2026-12-24 (PR #41, release #42), set to Log only on prod; a week of review (to ~2026-12-31), then On.
  Email v2 FINISHED 2026-12-24 (all "Done when" met; porting guide has an "Email v2" section; ARCHITECTURE.md +
  SHARED_ADMIN_MODULES.md drift logged in SHARED_FEEDBACK). Karl's later notes (attachments, Gmail copies,
  phone access) stay unscheduled. **Open 2026-12-25: deliverability check** (mail-tester 6.6/10, auth all
  passes, the `.world` TLD costs the points); next-step options await Karl, see "Deliverability check" in
  `docs/wip/email-v2.md`
  Start from the wip file's "Resume here"; later attachment ideas are listed there**
- **Git + Railway flow change (Karl, started 2026-12-22):** repos move to a GitHub org "Abundance Architecture"
  (AA, knowledgeCommons, HUV, FMW); `main` = staging, `release` = production, PR environments for feature branches.
  Since 2026-12-23 production deploys `release` and staging deploys `main`. Working SOPs (environments, PR
  lifecycle, fix-forward vs back-out, hotfix, seeding, staging refresh script) in
  `docs/wip/environments-and-deploys.md`.
  Logged in SHARED_FEEDBACK. The two "Admin SPA build output committed" gotchas below are now out of date
  (Railway builds `public/admin/`; gitignored since PR #34): logged in SHARED_FEEDBACK for Karl to fix
- **Site draft (new AA version, ACTIVE again per Karl 2026-12-22):** Karl is developing it on `feat/site-draft`,
  which Railway staging is connected to. The branch is far behind `main`; keep it, and don't merge or delete it
  without asking. Code and its docs (`docs/wip/site-draft.md`, `docs/wip/site-draft/`, `content/`) live only on
  that branch. (The 2026-12-12 pause and "repoint staging to email v2" are superseded)
- **Knowledge commons concept demo (started 2026-10-20):** from the `incoming/` briefs (now in
  `docs/wip/knowledge-commons/`). The commons is a separate repo (`kjzimmer/knowledgeCommons`, local clone next to
  this one) and Railway project (`knowledgeCommons`, service `livingSystems`). Live Holon (ask mode) + UX with
  labelled sample data; AA consumes it only via its public interface. Deployed and live (Holon answering) on
  2026-10-20; AA staging uses it for Learn, citations and a sample facilitated question. Commons work continues
  in the commons repo (its `CLAUDE.md` + `docs/STATUS.md`); AA's side: `docs/wip/knowledge-commons.md`.
  The participation demo planned 2026-10-21 ("Next on AA" in that wip file) is superseded: conversations will
  mostly live in the commons, and the AA draft that hosted the demo is paused
- Groups + CC/BCC (PR #30, deployed 2026-10-13): spec `docs/wip/email-groups.md`. Multi-recipient
  conversations with reply-all, saved Groups (admin → Groups), "Email this group", conversations filed under
  their group. Awaiting Karl's prod test (group email from karl@ → member reply-all → reply from Inbox)
- **Raw forward fixed 2026-12-12:** the Worker's `+aa-raw` backup forward had been failing silently (destination
  not verified in Cloudflare), so mail to non-app addresses was lost. Karl verified the destination; `karl@` and
  `knowledgeScout@` tested OK. Alerting on forward failure is part of email v2
- **Roadmap:** `docs/wip/conversations-roadmap.md`: direction (conversations → actionable projects) and
  build-ready sketches for attachments, images, per-person share links, Projects + AI synthesis, notes/labels,
  accounts, etc. Start future work from there
- Email + newsletter: spec `docs/wip/email-newsletter.md` (PR A ✅ → PR C newsletter ✅ →
  PR B1 conversations ✅ → PR B2 inbound ✅ + #20–#22 polish). Remaining: postal address + first issue (Karl),
  test suite, legacy contact_message drop, porting-guide refresh, shared-module write-ups, newsletter images.
  Porting guide: `docs/wip/email-porting-guide.md`
- Email follow-ups shipped: #12 (notify@ sender, Reply-To, logging, resubscribe), #13 (rate limit),
  #14 (`server/src/lib/brand.ts` = all site identity, for porting to HU/FMW)
- SHARED_FEEDBACK logged 2026-09-24/29: email/newsletter module gap, `worker/` folder +
  email decision gap, stale ARCHITECTURE.md, wrong SITE_DESIGN.md teaser tokens,
  Prisma client generation location, X-Real-IP rate limiting, `marked@^15` pin

**Transition complete (all three PRs merged):**
- PR1: Docs + minor fixes
- PR2: Folder restructure — `src/` → `server/`, `admin/` → `client/`
- PR3: Auth hardening — 15-min access token (memory-only) + 7-day HttpOnly refresh cookie,
  refresh/logout/me routes, RefreshToken DB table with bcrypt-hashed storage, token rotation on refresh

**Resolved 2026-09-25: per-visitor rate limiting.** Rate limiters key on Railway's `X-Real-IP`
(`server/src/lib/clientIp.ts`), not `trust proxy`. Measured in prod: X-Forwarded-For holds Cloudflare's
IP on the Cloudflare path, while X-Real-IP is the true client on both paths and can't be spoofed.
Don't "fix" this by enabling `trust proxy`


**Deferred:**
- Accounts + login (subscribers, team roles, invites), then per-user mailbox access. See
  `docs/wip/email-newsletter.md` → "Deferred: mailboxes". No extra admin logins until per-user access exists
- First-run admin setup via Resend (currently using `seed:admin` CLI script) — unblocked; folds into accounts work
  once email PR A ships

**Post-transition cleanup:** done — `docs/_transition/` removed

---

## Doc Map

*Read the relevant doc before starting any task in that area. Do not rely on memory.*

| Doc | Read it for |
|-----|------------|
| `shared/SHARED_TECH_STACK.md` | Stack decisions, version pins, folder structure, infrastructure |
| `shared/SHARED_ADMIN_MODULES.md` | Auth, CRM, inbox, analytics — backend contracts |
| `docs/TECH_STACK.md` | Site-specific packages, deviations from shared stack |
| `docs/ARCHITECTURE.md` | DB schema, API routes, data flows, folder notes |
| `docs/SITE_DESIGN.md` | Design system, CSS approach, component conventions |
| `docs/wip/{feature}.md` | Everything about a feature currently in development |

---

## Critical Gotchas

- **Express 5 wildcards** — use `/admin/*path` not `/admin/*` — bare `*` crashes at startup
- **Vite base path** — `base: '/admin/'` required in `admin/vite.config.ts` or admin SPA loads blank
- **Prisma generator** — always `provider = "prisma-client-js"` not `provider = "prisma-client"`
- **Prisma workflow** — `prisma migrate dev` locally, `prisma migrate deploy` on Railway. Never `db push`
- **Admin SPA build output committed** — `public/admin/` is committed to git. After changes to
  `client/src/`, run `npm run build` (or `cd client && npm run build`) and commit the updated
  `public/admin/` alongside the source changes or Railway serves stale output
- **NODE_ENV=production** — must be set explicitly in Railway environment variables. If a Railway
  deploy appears to succeed but the live site reflects old code, this is the first thing to check.
  See SHARED_TECH_STACK.md Gotchas for full explanation
- **Admin SPA build output committed** — `public/admin/` is committed to git (not gitignored).
  After any `npm run build:admin` or `npm run build`, commit the updated `public/admin/` files
  alongside the source changes or Railway will serve stale compiled output

---

## What Never Changes

- `public/index.html` — approved teaser design; do not restyle, restructure, or edit copy
- The visual design (typography, colors, layout) of the public page — approved and final
- All copy in `public/index.html` — approved and final

---

## Standing Rules

*These rules are identical across all sites. Do not modify this section.
If you identify a problem with these rules, append to `shared/SHARED_FEEDBACK.md`.*

### Session Start Checklist

Before doing anything else at the start of every session:

1. Check `incoming/` — if files are present, notify the user and ask whether to run
   the transition process before proceeding with other work
2. Read this file completely
3. Read the docs relevant to the current task (see Doc Map above)
4. Check `docs/wip/` for any features in flight that relate to the current task

### What CC Can and Cannot Edit

| Location | Permission |
|----------|-----------|
| `## Current State` section of this file | Read + Write |
| Everything else in this file | Read only |
| `shared/SHARED_FEEDBACK.md` | Append only |
| `docs/wip/*.md` | Read + Write |
| `docs/archive/` | No access — archiving is done manually |
| `shared/SHARED_TECH_STACK.md` | Read only |
| `shared/SHARED_ADMIN_MODULES.md` | Read only |
| `docs/TECH_STACK.md` | Read only |
| `docs/ARCHITECTURE.md` | Read only |
| `docs/SITE_DESIGN.md` | Read only |
| `docs/CONTENT.md` | Read only |
| All source files (`server/`, `client/`, `prisma/`) | Read + Write |

If something in a read-only doc is wrong, missing, or needs updating — log it in
`shared/SHARED_FEEDBACK.md` and proceed with best judgment for the current session.
Do not edit the doc directly.

### WIP File Discipline

- Every feature in active development gets a file: `docs/wip/{feature-name}.md`
- Name the file after the feature, not generically (never `temp.md` or `wip.md`)
- The wip file is the authoritative spec for that feature while it is in flight
- When the feature ships, notify the user — do not archive the wip file yourself;
  that is done manually after review in Claude.ai
- If a wip file exists for the current task, read it before writing any code

### Shared Doc Feedback

When you encounter a gap, conflict, or error in any shared doc:

1. Do not edit the shared doc
2. Append an entry to `shared/SHARED_FEEDBACK.md` using this format:

```
## [{date}] {shared doc filename}
**Site:** {this site's name}
**Type:** Gap | Conflict | Error | Suggestion
**Section:** {section heading in the shared doc}
**Issue:** {clear description of the problem}
**Suggested fix:** {what you think should change}
**Workaround used:** {what you did instead for this session}
```

3. Proceed with your best judgment for the current session
4. Note what you did in `## Current State`

### Incoming Folder Process

When files are present in `incoming/`:

1. Notify the user at session start: *"There are files in `incoming/` —
   [{list filenames}]. Do you want to run the transition process before we proceed?"*
2. If yes: read all files in `incoming/`, then write `incoming/_assessment.md`
   (see format below) before making any changes to the repo
3. Wait for user confirmation before proceeding with the transition
4. After a successful transition: move files to their proper locations, clear
   `incoming/`, update `## Current State`
5. If the transition cannot be completed cleanly: log blockers in
   `shared/SHARED_FEEDBACK.md`, leave `incoming/` in place, notify the user

**`_assessment.md` format:**

```markdown
# Transition Assessment — {Site Name}
**Date:** {date}
**Incoming files:** {list}

## Summary
{2-3 sentence overall assessment — how far is this site from compliance,
what is the biggest gap, is anything blocking a clean transition?}

## Gap Analysis

### {Shared doc or standard being assessed}
**Current state:** {what this site has now}
**Required state:** {what the standard requires}
**Gap:** {what needs to change}
**Complexity:** Low | Medium | High
**Blocking issues:** {anything that prevents a clean transition — or "None"}

## Transition Plan
{Ordered list of steps CC proposes to take, with rationale for the order}

## Questions for User
{Anything CC needs a decision on before proceeding}

## SHARED_FEEDBACK entries
{Any issues found in the shared docs themselves that need escalation}
```

### Code Quality Rules

- No `.js` files in `src/` — TypeScript only
- No `any` types without an explicit comment explaining why
- Routes call services — no Prisma calls in route files
- No hardcoded secrets — all sensitive values from environment variables
- Never commit `.env` — always keep `.env.example` current
