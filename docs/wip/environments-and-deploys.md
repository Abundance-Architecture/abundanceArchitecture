# Environments, branches and deploys: working SOPs

*Started 2026-12-23 from Karl's and Claude's discussion while moving to the main/release flow. Interim home:
Karl is drafting SOPs and standards in another project and will bring the result here; until then this file is
the reference. Proposed for `shared/` once it settles (logged in SHARED_FEEDBACK 2026-12-22).*

## Environments

| Environment | Deploys branch | Database | Purpose |
|---|---|---|---|
| **PR environment** (one per PR, Railway creates it) | the PR's branch | new and empty, filled by the sample seed | test one change in isolation |
| **staging** | `main` | a copy of production's data, refreshed as needed | prove merged code against real-shaped data |
| **production** | `release` | the real data | the live site |

- PR environments are created from **staging** (the base environment): its services and variables are copied;
  database contents, custom domains and code are not. They're deleted when the PR is merged or closed
- **Addresses:** staging is `abundancearchitecture-staging.up.railway.app`; PR environments are
  `abundancearchitecture-abundancearchitecture-pr-<n>.up.railway.app`, created automatically. Railway gives a PR
  environment a domain only because staging's service has a Railway domain: **keep it**. (Until 2026-12-24 staging
  had only the custom `draft.abundancearchitecture.world`, so PR domains had to be added by hand; `draft.` was
  removed from Railway and Cloudflare DNS (CNAME + Railway's TXT) on 2026-12-24)
- `PUBLIC_BASE_URL` (the address used in email links) is `https://${{RAILWAY_PUBLIC_DOMAIN}}` on staging, so
  staging and every PR environment link to their own address. Production keeps its real domain
- **Several PRs open at once:** each has its own environment, database (fresh sample seed), files and settings;
  none receives real mail. Merging one doesn't update the others: merge `main` into a branch to pick up what
  landed. Migrations run in merge order, so a branch whose migration is older than one already on `main` still
  applies fine (Prisma applies the missing ones). Each environment costs money while it runs; the never-merged
  site-draft PR (#37) runs all the time
- A push to a PR's branch redeploys its environment and **wipes files stored on its local disk** (attachments);
  re-post test fixtures afterwards
- Staging was created once by forking production. **Never re-fork it**: a fork copies production's variables
  (production secrets, `EMAIL_MODE=live`) over staging's. Refresh its *data* instead (below)

## The normal path for a change

1. Branch off `main` (`feat/…`, `fix/…`, `docs/…`)
2. Open a PR into `main` → Railway creates its PR environment (sample data, admin login from `SEED_ADMIN_*`).
   Test there
3. Merge into `main` (Karl approves every merge) → staging deploys and runs any new migrations on its copy of
   production. Test there
4. PR `main` → `release` (Karl approves) → production deploys. Check it (deploy log: migrations applied, server
   listening; site and admin load)
5. The merged branch is deleted by GitHub ("Automatically delete head branches" turned on for AA 2026-12-24;
   per repo: Settings → General → Pull Requests). Delete the local copy with `git branch -d <branch>`

## When something is wrong on staging

`main` isn't releasable while it holds unfinished work, so deal with it quickly:
- **Fix forward** (most common): a new PR with the fix, tested in its PR environment, merged into `main`. No data
  refresh; production later gets both changes in the order staging ran them
- **Back it out**: revert the PR on `main`, **then refresh staging's data** (below). Reverting removes code, not
  what its migration did to the database; Prisma migrations only go forward. Also refresh if a migration
  damaged data

## Hotfix (production broken while `main` isn't releasable)

Branch off `release` → PR into `release` (Karl approves) → production deploys → merge `release` back into `main`
so staging includes the fix.

## Data

- **Production and staging are never seeded.** The seed (`server/src/scripts/seed-sample.ts`, run by every deploy)
  acts only when `SEED_SAMPLE_DATA=true`, the environment isn't production and the database has no admin: in
  practice, a new PR environment. It sends no email. Fake data only (`@example.test`, names start with "Sample")
- **Never copy real data into PR environments**: they have public addresses and short lives
- **Refreshing staging's data** from production: before a release with significant migrations, after backing a
  change out, or when staging has drifted. Run from **Git Bash** in the repo root:

  ```
  bash scripts/refresh-staging-db.sh
  ```

  It dumps production, restores into staging, checks every table's row count against the dump, redeploys staging
  (re-applies migrations that are on `main` but not yet released, reloads caches) and always deletes the dump.
  It prints only table names and counts. Only data is replaced: staging's variables stay. Afterwards staging's
  admin login is production's. First run 2026-12-23: 21 tables matched

## Variables

- Each environment has its **own secrets**, never pasted from production (Railway incident 2026-10). Database URLs
  are references (`${{Postgres.DATABASE_URL}}`), never pasted strings
- Staging (and so every PR environment) keeps: `EMAIL_MODE=redirect` + `EMAIL_REDIRECT_TO` (staging holds real
  subscribers; all mail goes to Karl, subject prefixed `[→ real recipient]`), Cloudflare's Turnstile **test** keys,
  `SEED_SAMPLE_DATA=true`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (throwaway)
- Production must never have `SEED_SAMPLE_DATA`

## Email-specific

- Only production receives real mail (one Cloudflare Worker, on the real domain). Test inbound on staging/PR
  environments with signed fixture POSTs to `/api/inbound-email`
- Deploy Worker changes (`cd worker && npx wrangler deploy`) only **after** the app that understands them is on
  production
- Resend delivery webhooks all go to production; staging's sends show up there as unmatched events (harmless)

## Branches

- Long-lived: `main`, `release`. Everything else is short-lived and deleted once merged
- Unmerged branches are kept until a decision is made. `feat/site-draft` (the new AA version, not merged, far behind
  `main`) is kept; it's reached through a never-merged draft PR, i.e. its own PR environment

## Setup status (2026-12-23)

- ☑ `release` created; production deploys `release`, staging deploys `main` (verified)
- ☑ Seed variables on staging; staging's data refreshed from production with the script
- ☑ Repo moved to the GitHub org: `Abundance-Architecture/abundanceArchitecture` (2026-12-23). Railway's GitHub
  app installed on the org (all repos); branch lists needed Railway's GitHub authorization granted for the org,
  then the branch connections refreshed. Local remote updated. ☐ CLAUDE.md's GitHub line (read-only section): Karl
- ☑ PR Environments on (base = staging; bot and focused PR environments off). First one: PR #36 →
  `abundanceArchitecture-pr-36`, forked from staging, seeded; Karl logged in with the seed admin
- ☑ Draft PR from `feat/site-draft`: PR #37 (never merge it)
- ☑ Staging has a Railway domain, so PR environments get public URLs automatically; `draft.` removed (2026-12-24)
- ☐ Branch protection on `release` (changes only through PRs)
- ☐ Shared docs updated (SHARED_FEEDBACK 2026-12-22); CLAUDE.md "Admin SPA build output committed" gotchas
