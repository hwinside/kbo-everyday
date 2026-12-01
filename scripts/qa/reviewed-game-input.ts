/** Offline failure-boundary checks. Temporary files stay under review worktree. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readReviewedInput, backupReviewedGame, REVIEWED_GAME, REVIEWED_HASH } from "../lib/reviewed-game-input";

async function main() {
  const dir = mkdtempSync(".reviewed-input-test-");
  try {
    const fixture = "scripts/qa/fixtures/reviewed-game-input/kbo-reconstructed.json";
    const valid = readReviewedInput(fixture, [REVIEWED_GAME]);
    assert.equal(valid.hash, REVIEWED_HASH);
    for (const ids of [null, [], ["20260608HHLT0"], [REVIEWED_GAME, REVIEWED_GAME]]) {
      assert.throws(() => readReviewedInput(fixture, ids));
    }
    const changed = JSON.parse(readFileSync(fixture, "utf8"));
    changed.box.awayBatters[0].hit += 1;
    const bad = `${dir}/bad.json`;
    writeFileSync(bad, JSON.stringify(changed));
    assert.throws(() => readReviewedInput(bad, [REVIEWED_GAME]), /hash mismatch/);
    const idsFile = `${dir}/ids.json`;
    writeFileSync(idsFile, JSON.stringify([REVIEWED_GAME]));
    // Invalid DB URL must never be reached: failure must be the reviewed-input guard.
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/backfill-game-log-ledger.mts", "--apply", "--reviewed-input", bad, "--game-ids-file", idsFile, "--backup-file", `${dir}/never.json`], {
      encoding: "utf8", env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "invalid", SUPABASE_SERVICE_ROLE_KEY: "test-not-a-credential" }, timeout: 15000,
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Reviewed input strict count\/identity\/fields\/hash mismatch/);
    assert.equal(existsSync(`${dir}/never.json`), false);
    let fail = false;
    let rowCount = 38;
    let ledgerCount = 1;
    const client = { from(table: string) { return { select() { return { eq(key: string, id: string) {
      assert.equal(key, "game_id"); assert.equal(id, REVIEWED_GAME);
      return { async limit(cap: number) {
        assert.equal(cap, table === "player_game_logs" ? 100 : 2);
        const count = table === "player_game_logs" ? rowCount : ledgerCount;
        return { data: Array.from({ length: Math.min(count, cap) }, () => ({ game_id: id })), error: fail ? { message: "read failed" } : null };
      } };
    } }; } }; } } as unknown as SupabaseClient;
    const backup = `${dir}/backup.json`;
    await backupReviewedGame(client, backup, valid.sourceHash);
    assert.equal(JSON.parse(readFileSync(backup, "utf8")).rows.length, 38);
    await assert.rejects(backupReviewedGame(client, backup, valid.sourceHash), /EEXIST/);
    for (const count of [37, 39, 101]) {
      rowCount = count;
      const path = `${dir}/baseline-${count}.json`;
      await assert.rejects(backupReviewedGame(client, path, valid.sourceHash), /baseline changed/);
      assert.equal(existsSync(path), false);
    }
    rowCount = 38;
    ledgerCount = 2;
    await assert.rejects(backupReviewedGame(client, `${dir}/ledger-excess.json`, valid.sourceHash), /baseline changed/);
    assert.equal(existsSync(`${dir}/ledger-excess.json`), false);
    ledgerCount = 1;
    fail = true;
    await assert.rejects(backupReviewedGame(client, `${dir}/failed.json`, valid.sourceHash));
    assert.equal(existsSync(`${dir}/failed.json`), false);
    console.log("reviewed-game-input: PASS (raw strict replay, scope/hash rejection before DB, backup/read failure/no overwrite)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
