#!/bin/sh
set -eu
export LC_ALL=C
cd "$(dirname "$0")/.."
# Standard Ubuntu runners ship server tools outside PATH. Never skip the SQL suite.
if ! command -v initdb >/dev/null; then
  for bin in /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@17/bin; do
    if [ -x "$bin/initdb" ]; then PATH="$bin:$PATH"; fi
  done
fi
export PATH
command -v initdb >/dev/null || { echo "PostgreSQL server tools required" >&2; exit 1; }
d=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:?}}/review.XXXXXX")
initdb -D "$d/db" -E UTF8 --no-locale -A trust >/dev/null
pg_ctl -D "$d/db" -o "-c listen_addresses='' -k $d" -l "$d/log" -w start >/dev/null
trap 'pg_ctl -D "$d/db" -m fast -w stop >/dev/null' EXIT
candidate=false
if test -f supabase/migrations/20261213100000_community_review.sql; then candidate=true; fi
psql -X -q -v ON_ERROR_STOP=1 -v candidate="$candidate" -h "$d" -d postgres -f tests/community-review.sql
boards=false
if test -f supabase/migrations/20261213120000_community_boards.sql; then boards=true; fi
createdb -h "$d" boards
# Extract only the actual creation RPC; its dependencies are minimal isolated fixture tables.
python3 - "$d/create_poll.sql" <<'PY'
from pathlib import Path
import sys
sql = Path('supabase/migrations/20260727_community_poll.sql').read_text()
start = sql.index('CREATE OR REPLACE FUNCTION public.create_poll(')
Path(sys.argv[1]).write_text(sql[start:sql.index('$$;', start)+3])
PY
psql -X -q -v ON_ERROR_STOP=1 -v boards="$boards" -v poll_rpc="$d/create_poll.sql" -h "$d" -d boards -f tests/community-boards.sql
node --test tests/allteam-restore.test.mjs
python3 -B tests/allteam-notice.py
createdb -h "$d" restore_fixture
psql -X -q -v ON_ERROR_STOP=1 -h "$d" -d restore_fixture -f tests/allteam-restore.sql
