"""Run from repo root: python3 tests/namu-pg.py SNAPSHOT_JSON A17_DIR. No remote DB or embedding calls."""

import json
import os
import subprocess as sp
import sys
import tempfile
from pathlib import Path

if not __debug__:
    raise RuntimeError("assertions required")
fixtures = json.loads(
    sp.check_output(
        ["node", "--import", "tsx", "tests/namu-pg-fixture.mjs", *sys.argv[1:]]
    )
)
bin_dir = Path(os.environ.get("PG17_BIN", "/opt/homebrew/opt/postgresql@17/bin"))
folder = Path("supabase/migrations")
env = {"LC_ALL": "C", "PATH": os.environ["PATH"], "PGCLIENTENCODING": "UTF8"}


def pg(cmd, *args, check=False, **kw):
    return sp.run(
        [bin_dir / cmd, *args],
        env=env,
        check=check,
        text=True,
        capture_output=True,
        **kw,
    )


def sql(q, error=None):
    r = pg(
        "psql",
        "-XqAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        "VERBOSITY=verbose",
        "-h",
        d,
        "-p",
        "5432",
        "-U",
        "postgres",
        "-d",
        "postgres",
        input=q,
    )
    if error:
        assert r.returncode and error in r.stderr, (error, r.stderr[:140])
    elif r.returncode:
        raise RuntimeError(r.stderr[:230])
    return r.stdout.strip()


def snapshot():
    return sql(
        "select jsonb_agg(to_jsonb(c) order by id) from genius_rag_serving_chunks c;"
    )


def swap(f):
    s = f["src"]
    key = s["source_key"]
    n = len(f["next"])
    return f"set role service_role; select swap_namu_player('{key}',{s['active_claim_generation']},'{s['content_hash']}',{len(f['rows'])},'{f['hash']}',{n},{literal(f['next'])});"


def replay():
    sql(
        "create role service_role bypassrls; create role anon; create role authenticated;"
    )
    for prefix in (
        "20260731_baseball_genius_rag_sources.sql",
        "20260801_baseball_genius_rag_scoped_claim.sql",
        "20260801220000",
        "20260801223000",
        "20260801235000",
        "20260802010000",
        "20260802020000",
        "20260803030000",
        "20260803031000",
    ):
        (f,) = folder.glob(prefix + "*")
        sql(f.read_text())
    print(
        sql(
            "select version(),extversion,current_setting('server_encoding') from pg_extension where extname='vector';"
        )
    )
    sql(
        "alter default privileges in schema public grant all on tables to anon,authenticated,service_role; alter default privileges in schema public grant execute on functions to anon,authenticated;"
    )
    migration = folder / "20261224163000_namu_recovery.sql"
    if migration.exists():
        sql(migration.read_text())
    assert (
        sql("select to_regprocedure('public.restore_namu_player(uuid)') is not null;")
        == "t"
    ), "missing restore RPC"
    for f in fixtures:
        s = f["src"]
        key = s["source_key"]
        rows = f["rows"]
        assert len({x["claim_token"] for x in rows}) == 1
        data = literal(f)
        sql(f"""create temp table seed as select {data} j;
        insert into genius_rag_sources(source_key,source_kind,entity_type,entity_id,page_title,candidate_urls,canonical_url,resolution_status,source_grade,identity_fingerprint,ingestion_status,claim_token,claim_generation,lease_until)
        select x.source_key,'namu_document','player',x.entity_id,x.page_title,array[x.canonical_url],x.canonical_url,'resolved','tier2',x.source_key,'ingesting',(j#>>'{{rows,0,claim_token}}')::uuid,x.active_claim_generation,now()+interval '1 hour' from seed,jsonb_populate_record(null::genius_rag_sources,j->'src') x;
        {seed_insert} from seed,jsonb_populate_recordset(null::genius_rag_chunks,j->'rows') x;
        """)
        sql(
            f"""update genius_rag_sources s set ingestion_status='ready',active_claim_generation=s.claim_generation,claim_token=null,lease_until=null,revision=x.revision,content_hash=x.content_hash,crawled_at=x.crawled_at,ingested_at=now(),stale_after=now()+interval '1 day',metadata=coalesce(x.metadata,'{{}}'::jsonb) from jsonb_populate_record(null::genius_rag_sources,{data}->'src') x where x.source_key=s.source_key;"""
        )
    sql(
        "select setval(pg_get_serial_sequence('genius_rag_chunks','id'),max(id)) from genius_rag_chunks;"
    )
    original = snapshot()
    assert len(json.loads(original)) == 20
    for f in fixtures:
        s = f["src"]
        key = s["source_key"]
        n = len(f["next"])

        sql(swap(f).replace(key, "namu:player:0", 1), "outside pilot")
        full = n
        n = 1
        tail = f["next"][1:]
        f["next"] = f["next"][:1]
        sql(swap(f), "incomplete snapshot")
        assert snapshot() == original
        n = full
        f["next"].extend(tail)
        # Wrong-dimension casts can abort the WASM runtime. Exercise native pgvector.
        last = f["next"][-1]
        vector = last["embedding"]
        last["embedding"] = "[1]"
        sql(swap(f), "expected 768 dimensions, not 1")
        last["embedding"] = vector
        assert snapshot() == original
        sql("""create function fail_delete() returns trigger language plpgsql as $$begin raise exception 'forced after activation'; end$$;
        create trigger stop_swap before delete on genius_rag_chunks for each row execute function fail_delete();""")
        sql(swap(f), "forced after activation")
        assert snapshot() == original
        assert (
            sql(f"select count(*) from genius_namu_backups where source_key='{key}';")
            == "0"
        )
        sql("drop trigger stop_swap on genius_rag_chunks; drop function fail_delete();")
        bid = sql(swap(f))
        # Redeployment must preserve the live backup, grants and restore path.
        sql(migration.read_text())
        active = snapshot()
        assert active != original
        a = [r for r in json.loads(active) if r["source_key"] == key]
        assert len(a) == n
        assert [r["content"] for r in a] == [r["content"] for r in f["next"]]
        restore = f"select restore_namu_player('{bid}');"
        for role in ("anon", "authenticated"):
            for q in (
                "select * from genius_namu_backups;",
                restore,
                swap(f).split("; ", 1)[1],
            ):
                sql(f"set role {role}; " + q, "42501")
        assert snapshot() == active
        assert sql("set role service_role; " + restore) == "t"
        assert snapshot() == original
        sql(restore, "stale backup")
        print(
            key,
            len(f["rows"]),
            n,
            "exact full rows + vectors / failure / permissions PASS",
        )
    f = fixtures[-1]
    s = f["src"]
    key = s["source_key"]

    def refresh():
        gen, h = sql(
            f"select active_claim_generation,content_hash from genius_rag_sources where source_key='{key}';"
        ).split("|")
        s["active_claim_generation"] = int(gen)
        s["content_hash"] = h
        return sql(swap(f))

    stale = refresh()
    f["rows"] = f["next"]
    latest = refresh()
    assert latest != stale
    newer = snapshot()
    sql(f"set role service_role;select restore_namu_player('{stale}');", "stale backup")
    assert snapshot() == newer
    print("later completion preserved PASS")


def literal(x):
    return "'" + json.dumps(x, ensure_ascii=False).replace("'", "''") + "'::jsonb"


cols = "id,source_key,source_kind,entity_type,entity_id,page_title,canonical_url,revision,section_path,chunk_index,content,document_content_hash,content_hash,source_grade,crawled_at,as_of,claim_token,claim_generation,embedding,metadata,created_at"
seed_insert = (
    f"insert into genius_rag_chunks({cols}) overriding system value select "
    + ",".join("x." + c for c in cols.split(","))
)
with tempfile.TemporaryDirectory(prefix="nr-", dir=os.environ["TMPDIR"]) as d:
    db = d + "/db"
    pg("initdb", "-D", db, "-U", "postgres", "-A", "trust", "-E", "UTF8", check=True)
    pg(
        "pg_ctl",
        "-D",
        db,
        "-w",
        "-o",
        f"-k {d} -c listen_addresses= -p 5432",
        "-l",
        d + "/log",
        "start",
        check=True,
    )
    try:
        replay()
    finally:
        pg("pg_ctl", "-D", db, "-m", "fast", "-w", "stop", check=True)
