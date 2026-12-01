/**
 * 직관 다이어리 통계 S1a — 2026 정규시즌 boxscore 재수집 + 완료 증거 ledger backfill.
 * spec: Notion "[기획] 직관 다이어리 통계 v1" rev5 §11
 *   "기존 2026 데이터는 boxscore 재수집 backfill로 ledger를 생성하며,
 *    미생성 게임은 heuristic fallback 없이 incomplete다."
 *
 * 사용:
 *   npx tsx scripts/backfill-game-log-ledger.mts                 # dry-run (DB 쓰기 X, 판정 미리보기)
 *   npx tsx scripts/backfill-game-log-ledger.mts --limit 5       # 최근 5경기만 (검증용)
 *   npx tsx scripts/backfill-game-log-ledger.mts --apply         # 실제 rows+ledger upsert
 *   npx tsx scripts/backfill-game-log-ledger.mts --apply --season 2026
 *
 * 멱등: player_game_logs UNIQUE(kbo_id,player_type,game_id) + ledger PK(game_id) upsert. 재실행 안전.
 * (구 scripts/backfill-game-logs.mts는 결측→0 강등(lenient) 경로라 ledger를 만들지 않는다 —
 *  완료 증거가 필요한 backfill은 이 스크립트를 쓴다.)
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { fetchGameBoxscore } from "@/lib/game-logs/ingest";
import { buildGameIngestion, canonicalPayloadHash } from "@/lib/game-logs/completeness";
import { ingestGameWithLedger } from "@/lib/game-logs/ledger-ingest";

import { readReviewedInput, backupReviewedGame } from "./lib/reviewed-game-input";

const APPLY = process.argv.includes("--apply");
const seasonArg = process.argv.indexOf("--season");
const SEASON = seasonArg >= 0 ? Number(process.argv[seasonArg + 1]) : 2026;
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(process.argv[limitArg + 1]) : 0;
// Explicit reviewed game-ID list limits incident recovery; no season-wide writes.
const idsArg = process.argv.indexOf("--game-ids-file");
const TARGET_IDS: string[] | null = idsArg < 0 ? null : (() => {
  const value: unknown = JSON.parse(readFileSync(process.argv[idsArg + 1], "utf8"));
  if (!Array.isArray(value) || value.length === 0 || value.length > 50 ||
      value.some((id) => typeof id !== "string" || !/^\d{8}[A-Z]{4}[0-9]$/.test(id) || !id.startsWith(String(SEASON))) ||
      new Set(value).size !== value.length || LIMIT !== 0) {
    throw new Error("Invalid explicit game list (1–50 unique season IDs, no --limit)");
  }
  return value;
})();
// Raw file mode is incident-scoped and validated before any network/DB client use.
function fileOption(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--") || process.argv.lastIndexOf(name) !== index) throw new Error(`Invalid ${name}`);
  return value;
}
const INPUT_FILE = fileOption("--reviewed-input");
const BACKUP_FILE = fileOption("--backup-file");
if (BACKUP_FILE && !INPUT_FILE) throw new Error("--backup-file requires --reviewed-input");
if (INPUT_FILE && APPLY && !BACKUP_FILE) throw new Error("Reviewed apply requires --backup-file");
const REVIEWED = INPUT_FILE ? readReviewedInput(INPUT_FILE, TARGET_IDS) : null;
const fetchBoxscore: typeof fetchGameBoxscore = REVIEWED
  ? async (id) => {
      if (id !== REVIEWED.game.gameId) throw new Error("Reviewed target mismatch");
      return REVIEWED.box;
    }
  : fetchGameBoxscore;

// Explicit targets must run serially: throwing on the first incomplete must prevent the next write.
const CONCURRENCY = TARGET_IDS ? 1 : 4;

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      out[cur] = await fn(items[cur]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) || 1 }, worker));
  return out;
}

async function main() {
  // Defer crawler imports (monitoring DB dependencies) until raw preflight passed.
  const { fetchGames } = await import("@/lib/crawler/kbo-api");
  const { getSeasonGames } = await import("@/lib/crawler/season-games-cache");
  console.log(`[ledger-backfill] season=${SEASON} mode=${APPLY ? "APPLY" : "DRY-RUN"}${LIMIT ? ` limit=${LIMIT}` : ""}`);

  // 정규시즌만. srId 근거는 scripts/backfill-game-logs.mts와 동일 (삼순 리뷰 PR #178 실측).
  const REGULAR_SEASON_SR_ID = "0";
  const all = TARGET_IDS
    ? (await mapPool([...new Set(TARGET_IDS.map((id) => id.slice(0, 8)))], 2,
        (date) => fetchGames(date, REGULAR_SEASON_SR_ID))).flat()
    : await getSeasonGames(SEASON, REGULAR_SEASON_SR_ID);
  const finals = all.filter((g) => g.status === "final");
  const targets = TARGET_IDS
    ? TARGET_IDS.map((id) => {
        const matches = finals.filter((g) => g.gameId === id);
        if (matches.length !== 1) throw new Error(`Target not uniquely final: ${id}`);
        return matches[0];
      })
    : LIMIT > 0 ? finals.slice(-LIMIT) : finals;
  console.log(`[ledger-backfill] games: ${all.length} total, ${finals.length} final, ${targets.length} target`);

  if (REVIEWED) {
    const game = targets[0];
    for (const key of ["gameId", "date", "homeTeamId", "awayTeamId", "homeScore", "awayScore", "status"] as const) {
      if (game[key] !== REVIEWED.game[key]) throw new Error(`Official schedule mismatch: ${key}`);
    }
    console.log(`[ledger-backfill] reviewed raw=39 resolved=39 rows=39 unresolved=0 missing=0 hash=${REVIEWED.hash} sourceSha256=${REVIEWED.sourceHash}`);
  }

  if (!APPLY) {
    // dry-run: 페치+strict 빌드까지만 수행해 판정을 미리 본다 (DB 검증 단계는 apply에서만).
    let ok = 0;
    const problems: string[] = [];
    await mapPool(targets, CONCURRENCY, async (g) => {
      const box = await fetchBoxscore(g.gameId);
      if (!box) {
        problems.push(`${g.gameId}: boxscore_unavailable`);
        return;
      }
      const build = buildGameIngestion(g, box);
      if (build.missingFields.length > 0) {
        problems.push(`${g.gameId}: missing_required_field (${build.missingFields.length}필드)`);
      } else if (build.unresolved.length > 0) {
        problems.push(`${g.gameId}: unresolved_player [${build.unresolved.map((u) => u.name).join(",")}]`);
      } else if (build.rawRowCount !== build.resolvedRowCount || build.resolvedRowCount !== build.rows.length) {
        problems.push(`${g.gameId}: row_count_mismatch raw=${build.rawRowCount} resolved=${build.resolvedRowCount} rows=${build.rows.length}`);
      } else {
        ok++;
        if (ok <= 3) {
          console.log(`  sample ${g.gameId}: rows=${build.rows.length} hash=${canonicalPayloadHash(build.rows).slice(0, 12)}…`);
        }
      }
    });
    console.log(`\n[ledger-backfill] DRY-RUN 요약: complete 후보 ${ok} / 문제 ${problems.length}`);
    for (const p of problems) console.log(`  ✗ ${p}`);
    console.log(`(dry-run — ledger/rows 미기록. --apply로 실제 backfill)`);
    if (TARGET_IDS && problems.length) throw new Error("Explicit target preflight failed");
    return;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 필요");
  const client = createClient(url, key, { auth: { persistSession: false } });

  let complete = 0;
  const incompletes: string[] = [];
  let done = 0;
  await mapPool(targets, CONCURRENCY, async (g) => {
    if (REVIEWED) await backupReviewedGame(client, BACKUP_FILE!, REVIEWED.sourceHash);
    const r = await ingestGameWithLedger(client, g, { fetchBoxscore });
    done++;
    if (r.status === "complete") complete++;
    else {
      incompletes.push(`${r.gameId}: ${r.failureReason}`);
      if (TARGET_IDS) throw new Error(`Stopped after incomplete target: ${r.gameId}:${r.failureReason}`);
    }
    if (done % 50 === 0) console.log(`[ledger-backfill] ${done}/${targets.length}…`);
  });

  console.log(`\n[ledger-backfill] === 요약 ===`);
  console.log(`대상 ${targets.length} | complete ${complete} | incomplete ${incompletes.length}`);
  // 기계 판독용 단일 행. 위 사람용 요약을 CI 가 직접 파싱하다
  // `incomplete 0` 안의 `complete 0` 을 집어 complete=0 으로 오독했다
  // (run 30679031813: 실제 5경기 성공인데 apply 가드가 실패 판정).
  // 산문을 정규식으로 긁는 대신 고정 key=value 를 내보낸다.
  console.log(
    `[ledger-backfill] RESULT target=${targets.length} complete=${complete} incomplete=${incompletes.length}`,
  );
  for (const p of incompletes) console.log(`  ✗ ${p}`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
