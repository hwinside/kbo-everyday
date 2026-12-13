#!/bin/sh
set -eu
export LC_ALL=C
cd "$(dirname "$0")/.."
d=$(mktemp -d "${TMPDIR:?}/review.XXXXXX")
initdb -D "$d/db" -E UTF8 --no-locale -A trust >/dev/null
pg_ctl -D "$d/db" -o "-c listen_addresses='' -k $d" -l "$d/log" -w start >/dev/null
trap 'pg_ctl -D "$d/db" -m fast -w stop >/dev/null' EXIT
candidate=false
if test -f supabase/migrations/20261213100000_community_review.sql; then candidate=true; fi
psql -X -q -v ON_ERROR_STOP=1 -v candidate="$candidate" -h "$d" -d postgres -f tests/community-review.sql
