import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const key = "namu:player:64340";
const root = "https://namu.wiki/w/test";
const base = sha("testold");
const token = "00000000-0000-4000-8000-000000000001";
function chunks(mark: string) {
  return ["test", "test/child"].map((section_path, chunk_index) => {
    const content = `${mark} ${section_path} ${"synthetic ".repeat(10)}end`;
    return {
      section_path,
      chunk_index,
      content,
      revision: mark,
      content_hash: sha(content),
      document_content_hash: sha(section_path + mark),
      metadata: { documentCanonicalUrl: root + (chunk_index ? "/child" : "") },
      crawled_at: "2026-12-24T00:00:00Z",
      as_of: "2026-12-24",
      embedding: JSON.stringify(Array(768).fill(chunk_index + (mark === "old" ? 1 : 3))),
    };
  });
}

test("Namu: real migrations, guarded swap, rollback, backup integrity and permissions", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  const dir = "supabase/migrations";
  const migration = "20261224163000_namu_recovery.sql";
  const load = (file: string) => readFileSync(`${dir}/${file}`, "utf8");
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = load(file);
    if (
      /genius_rag_sources|genius_rag_chunks|genius_rag_serving_chunks|claim_baseball_genius_rag|search_baseball_genius_player_chunks|genius_doc_season/.test(
        sql,
      )
    )
      await db.exec(sql);
  }
  await db.exec(`DELETE FROM genius_rag_sources WHERE source_key='${key}'; INSERT INTO genius_rag_sources(source_key,source_kind,entity_type,entity_id,page_title,candidate_urls,canonical_url,resolution_status,source_grade,identity_fingerprint,ingestion_status,claim_token,claim_generation,lease_until)
    VALUES ('${key}','namu_document','player','64340','test',array['${root}'],'${root}','resolved','tier2','fixture','ingesting','${token}',1,now()+interval '1 hour');`);
  await db.query(
    `INSERT INTO genius_rag_chunks(source_key,entity_type,entity_id,page_title,canonical_url,revision,section_path,chunk_index,content,document_content_hash,content_hash,source_grade,crawled_at,as_of,claim_token,claim_generation,embedding,metadata)
    SELECT '${key}','player','64340','test','${root}',revision,section_path,chunk_index,content,document_content_hash,content_hash,'tier2',crawled_at,as_of,'${token}',1,embedding,metadata
    FROM jsonb_populate_recordset(null::genius_rag_chunks,$1::jsonb)`,
    [JSON.stringify(chunks("old"))],
  );
  await db.exec(
    `UPDATE genius_rag_sources SET ingestion_status='ready',active_claim_generation=1,claim_token=null,lease_until=null,revision='old',content_hash='${base}',crawled_at='2026-12-24T00:00:00Z',ingested_at=now(),stale_after=now()+interval '1 day',metadata='{}' WHERE source_key='${key}';`,
  );
  const snapshot = async () =>
    (await db.query("select to_jsonb(c)::text from genius_rag_serving_chunks c order by id")).rows;
  const original = await snapshot();
  assert.equal(original.length, 2);
  const rows = chunks("new");
  const swap = async (input = rows, generation = 1, hash = base, count = 2, source = key) =>
    (
      await db.query<{ bid: string }>("select swap_namu_player($1,$2,$3,$4,$5,$6,$7::jsonb) as bid", [
        source,
        generation,
        hash,
        count,
        sha("after"),
        input.length,
        JSON.stringify(input),
      ])
    ).rows[0].bid;
  const restore = (bid: string) => db.query("select restore_namu_player($1)", [bid]);
  await db.exec("set role service_role");
  await assert.rejects(swap(rows, 1, base, 2, "namu:player:0"), /outside pilot/);
  await assert.rejects(swap(rows, 2), /stale or invalid/);
  await assert.rejects(swap(rows, 1, sha("wrong")), /stale or invalid/);
  await assert.rejects(swap(rows, 1, base, 3), /incomplete snapshot/);
  for (const change of [
    { content: rows[1].content + "!" },
    { embedding: "[1]" },
    { embedding: undefined },
    { section_path: "test" },
    { metadata: { documentCanonicalUrl: root } },
  ]) {
    await assert.rejects(swap([rows[0], { ...rows[1], ...change }] as typeof rows));
  }
  await assert.rejects(swap([...rows].reverse()));
  await assert.rejects(swap(rows.slice(0, 1)), /incomplete snapshot/);
  await assert.rejects(
    swap([{ ...rows[0], content: rows[0].content.repeat(2) }, rows[0]]),
    /incomplete snapshot/,
  );
  const short = "x".repeat(42);
  await assert.rejects(
    swap(rows.map((r) => ({ ...r, content: short, content_hash: sha(short) }))),
    /incomplete snapshot/,
  );
  await db.exec("reset role");
  assert.deepEqual(await snapshot(), original);
  assert.equal((await db.query("select * from genius_namu_backups")).rows.length, 0);
  await db.exec(`create function fail_delete() returns trigger language plpgsql as $$begin raise exception 'forced failure'; end$$;
    create trigger fail before delete on genius_rag_chunks for each row execute function fail_delete();`);
  await assert.rejects(swap(), /forced failure/);
  assert.deepEqual(await snapshot(), original);
  await db.exec("drop trigger fail on genius_rag_chunks; set role service_role");
  const bid = await swap();
  await db.exec("reset role");
  const dirPath = mkdtempSync(join(tmpdir(), "namu-receipt-"));
  t.after(() => rmSync(dirPath, { recursive: true, force: true }));
  const receipt = join(dirPath, "backup.jsonl");
  const cli = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/baseball-qa/rag/run-namu-pilot.mjs", "--restore", receipt, ...args],
      { encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test" } },
    );
  writeFileSync(receipt, JSON.stringify({ player: "64340", origin: "https://example.invalid" }) + "\n");
  assert.match(cli().stderr, /invalid receipt/);
  writeFileSync(
    receipt,
    JSON.stringify({ player: "64340", origin: "https://example.invalid", backupId: bid }) + "\n",
    { flag: "a" },
  );
  const preview = cli();
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).backupId, bid);
  assert.match(cli("--apply").stderr, /requires --confirm/);
  assert.match(cli("--apply", "--confirm", "wrong").stderr, /confirmation mismatch/);
  const active = await snapshot();
  assert.notDeepEqual(active, original);
  assert.equal(active.length, 2);
  await db.exec(load(migration));
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query("select * from genius_namu_backups"), /permission denied/);
    await assert.rejects(restore(bid), /permission denied/);
    await assert.rejects(swap(), /permission denied/);
    await db.exec("reset role");
  }
  await db.exec(`update genius_namu_backups set payload=payload || '{"tampered":true}'::jsonb`);
  await assert.rejects(restore(bid), /damaged backup/);
  assert.deepEqual(await snapshot(), active);
  await db.exec("update genius_namu_backups set payload=payload-'tampered'; set role service_role");
  await restore(bid);
  await assert.rejects(restore(bid), /stale backup/);
  await db.exec("reset role");
  assert.deepEqual(await snapshot(), original);
  const state = await db.query<{ mode: string | null }>(
    "select metadata->>'contentHashMode' as mode from genius_rag_sources where source_key=$1",
    [key],
  );
  assert.equal(state.rows[0].mode, null);
  const stale = await swap();
  await db.exec("update genius_namu_backups set installed_hash=repeat('0',64) where restored_at is null");
  await assert.rejects(restore(stale), /stale backup/);
  await db.exec(
    `update genius_namu_backups set installed_hash='${sha("after")}',installed_token='${token}' where restored_at is null`,
  );
  await assert.rejects(restore(stale), /stale backup/);
  await db.exec(
    `update genius_namu_backups set installed_token=(select claim_token from genius_rag_chunks where source_key='${key}' limit 1) where restored_at is null`,
  );
  await swap(rows, 3, sha("after"));
  const latest = await snapshot();
  await assert.rejects(restore(stale), /stale backup/);
  assert.deepEqual(await snapshot(), latest);
});
