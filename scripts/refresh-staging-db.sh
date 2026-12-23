#!/usr/bin/env bash
# Refresh Railway STAGING's database with a copy of PRODUCTION's data.
# SOP: docs/wip/environments-and-deploys.md ("Refreshing staging's data").
#
# Run from Git Bash in the repo root (not PowerShell/cmd: bash isn't on their PATH here):
#   bash scripts/refresh-staging-db.sh         asks you to type "staging" to confirm
#   bash scripts/refresh-staging-db.sh --yes   no prompt
#
# What it does:
#   1. Dumps production (pg_dump) to a temp file that is ALWAYS deleted on exit (it holds personal data)
#   2. Counts rows per table in the dump (an exact snapshot; live production keeps changing)
#   3. Empties staging's public schema and restores the dump into it
#   4. Counts rows on staging and compares them with the dump's
#   5. Redeploys staging's app: unreleased migrations on `main` re-apply, and in-memory caches reload
# It never prints data: only table names and row counts. Staging keeps its own variables (EMAIL_MODE=redirect etc.);
# only the data is replaced. The target is fixed to staging and can't be changed by an argument.
#
# Needs: Railway CLI logged in (`railway login`), run from Git Bash. Notes on `railway ssh`: the remote command
# must be ONE quoted string (Railway joins the args and the remote shell re-parses them); stdin is forwarded.

set -euo pipefail

PROJECT="319798ac-73b1-49c4-ac01-5616ef705d98" # Railway project "Abundance Architecture"
SOURCE="production"
TARGET="staging"                              # fixed: this script must never write to production
DB_SERVICE="Postgres"
APP_SERVICE="abundanceArchitecture"

[ "$TARGET" = "staging" ] && [ "$SOURCE" = "production" ] || { echo "refusing: source/target edited" >&2; exit 1; }

if [ "${1:-}" != "--yes" ]; then
  echo "This REPLACES all data in Railway '$TARGET' with a copy of '$SOURCE'."
  read -r -p "Type 'staging' to continue: " answer
  [ "$answer" = "staging" ] || { echo "Cancelled."; exit 1; }
fi

DUMP="$(mktemp "${TMPDIR:-/tmp}/aa-prod-dump.XXXXXX")"
PROD_COUNTS="$(mktemp)"; STAGING_COUNTS="$(mktemp)"
cleanup() { rm -f "$DUMP" "$PROD_COUNTS" "$STAGING_COUNTS"; }
trap cleanup EXIT INT TERM

ssh_db() { # ssh_db <environment> <remote command>; stdin is forwarded
  railway ssh -p "$PROJECT" -e "$1" -s "$DB_SERVICE" -- "$2"
}

# Exact row count of every table in public, one "table|count" per line (sent on stdin: no quoting games)
COUNT_SQL="SELECT table_name || '|' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;"
count_rows() { # count_rows <environment> > file
  echo "$COUNT_SQL" | ssh_db "$1" 'psql -U $PGUSER -d $PGDATABASE -At -v ON_ERROR_STOP=1' | tr -d '\r' | grep '|'
}

echo "1/5 Dumping $SOURCE…"
ssh_db "$SOURCE" 'pg_dump -U $PGUSER -d $PGDATABASE --no-owner --no-privileges' | tr -d '\r' > "$DUMP"
grep -q 'PostgreSQL database dump complete' "$DUMP" || { echo "dump looks incomplete; staging NOT touched" >&2; exit 1; }
echo "    $(du -h "$DUMP" | cut -f1) dumped"

echo "2/5 Counting rows in the dump…"
# Expected counts come from the dump itself (an exact snapshot), not from live production, which keeps changing.
# Plain-format COPY data is one row per line, ended by a "\." line.
awk '/^COPY public\./ { t = $2; sub(/^public\./, "", t); gsub(/"/, "", t); n = 0; inside = 1; next }
     inside && /^\\\.$/ { print t "|" n; inside = 0; next }
     inside { n++ }' "$DUMP" | LC_ALL=C sort > "$PROD_COUNTS"
echo "    $(wc -l < "$PROD_COUNTS" | tr -d ' ') tables"

echo "3/5 Restoring into $TARGET…"
{ echo 'SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;'; cat "$DUMP"; } \
  | ssh_db "$TARGET" 'psql -U $PGUSER -d $PGDATABASE -v ON_ERROR_STOP=1 -q' > /dev/null

echo "4/5 Comparing row counts…"
count_rows "$TARGET" | LC_ALL=C sort > "$STAGING_COUNTS"
if diff -q "$PROD_COUNTS" "$STAGING_COUNTS" > /dev/null; then
  echo "    all $(wc -l < "$PROD_COUNTS" | tr -d ' ') tables match"
else
  echo "    MISMATCH (table|production vs table|staging):" >&2
  diff "$PROD_COUNTS" "$STAGING_COUNTS" >&2 || true
  exit 1
fi

echo "5/5 Redeploying $TARGET's app (re-runs migrations from main, reloads caches)…"
railway redeploy -p "$PROJECT" -e "$TARGET" -s "$APP_SERVICE" -y > /dev/null
echo "Done. Staging now has production's data, including production's admin login. The dump file was deleted."
