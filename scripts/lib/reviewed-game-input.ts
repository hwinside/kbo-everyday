/** Incident-scoped, reviewed raw source; never accepts prebuilt DB rows. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { KboGame } from "@/lib/crawler/kbo-api";
import type { GameBoxscore } from "@/lib/game-logs/ingest";
import { buildGameIngestion, canonicalPayloadHash } from "@/lib/game-logs/completeness";

export const REVIEWED_GAME = "20260607HHLT0";
export const REVIEWED_HASH = "dada0e2171d1e7bc4adac9ee692c669533f3bda6010f34808628167cb87e2ca1";
const EXPECTED_GAME = { gameId: REVIEWED_GAME, date: "20260607", homeTeamId: 7, awayTeamId: 9, homeScore: 8, awayScore: 9, status: "final" };
export function readReviewedInput(path: string, ids: string[] | null) {
  if (ids?.length !== 1 || ids[0] !== REVIEWED_GAME) throw new Error("Reviewed input requires the single reviewed --game-ids-file target");
  const text = readFileSync(path, "utf8");
  const input = JSON.parse(text) as { game: KboGame; box: GameBoxscore };
  if (!input?.game || !input.box || Object.entries(EXPECTED_GAME).some(([k, v]) => input.game[k as keyof KboGame] !== v)) {
    throw new Error("Reviewed game identity/score mismatch");
  }
  const build = buildGameIngestion(input.game, input.box);
  const hash = canonicalPayloadHash(build.rows);
  if (build.rawRowCount !== 39 || build.resolvedRowCount !== 39 || build.rows.length !== 39 || build.unresolved.length || build.missingFields.length || hash !== REVIEWED_HASH) {
    throw new Error("Reviewed input strict count/identity/fields/hash mismatch");
  }
  return { ...input, hash, sourceHash: createHash("sha256").update(text).digest("hex") };
}

/** Read-only DB queries, then exclusive local backup. No overwrite or DB write. */
export async function backupReviewedGame(client: SupabaseClient, path: string, sourceHash: string) {
  // Limits exceed expected counts: excess rows must fail, never truncate to 38/1.
  // query-guard: bounded -- one fixed game; cap 100 exceeds required baseline 38, excess aborts before writes.
  const rows = await client.from("player_game_logs").select("*").eq("game_id", REVIEWED_GAME).limit(100);
  if (rows.error || !rows.data) throw new Error("Failed reading target rows for backup");
  // query-guard: bounded -- one fixed game ledger; cap 2 detects any violation of the required single-row baseline.
  const ledger = await client.from("player_game_log_ingestions").select("*").eq("game_id", REVIEWED_GAME).limit(2);
  if (ledger.error || !ledger.data || ledger.data.length !== 1 || rows.data.length !== 38) throw new Error("Backup baseline changed: expected 38 rows and one ledger; stop for re-review");
  const text = JSON.stringify({ gameId: REVIEWED_GAME, capturedAt: new Date().toISOString(), sourceHash, expectedHash: REVIEWED_HASH, rows: rows.data, ledger: ledger.data }, null, 2) + "\n";
  writeFileSync(path, text, { flag: "wx", mode: 0o600 });
  const hash = createHash("sha256").update(text).digest("hex");
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== hash) throw new Error("Backup readback mismatch");
  console.log(`[ledger-backfill] backup rows=38 ledger=1 sha256=${hash}`);
}
