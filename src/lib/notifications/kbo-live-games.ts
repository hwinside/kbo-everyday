import type { KboRawGame } from "@/types/api";
import { recordLiveScoreAgreement, recordLiveScoreObservation } from "./live-activity-score-evidence";
import { parseKboGameListPayload } from "@/lib/notifications/widget-fast-loop";
import { fetchNaverGames } from "@/lib/crawler/naver-games";
import type { KboGame } from "@/lib/crawler/kbo-api";
import { fetchKboGamesOnly } from "@/lib/crawler/kbo-api";
import { resolveNaverGameId } from "@/lib/crawler/naver-game-id";
import { confirmKboOffday } from "@/lib/crawler/kbo-offday";

const KBO_MAIN = "https://www.koreabaseball.com/ws/Main.asmx";
const KBO_BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export const NAVER_UNKNOWN_RUNNER_ORDER = 99;
const KBO_PRIMARY_BUDGET_MS = 1_500;
// Naver-primary 변형(fetchLiveGamesNaverPrimary)에서 Naver schedule 조회에 주는 상한.
// 이 안에 안 끝나면 KBO-primary fallback 이 남은 deadline 을 쓸 수 있게 유계한다.
const NAVER_PRIMARY_BUDGET_MS = 3_000;
// Naver-primary 때 KBO 준정적 필드(선발·승패투·순위) enrich 조회 상한. 비차단·베스트이포트—
// 실패해도 Naver-only 로 진행(선발만 빈 값, 라이브 상태는 Naver 유지).
const KBO_ENRICH_BUDGET_MS = 1_500;
// ⓓ relay 보호 예산(#1315 후속, 삼순 2026-08-28 ⓓⓔⓕ 스코프): per-game relay evidence 조회 상한.
// 종전엔 evidence 가 절대 deadline(최대 10s)까지 매달릴 수 있어, relay 열화 시 실패 확정이
// 늦고(그 틱 통째 소모) frames 폴백을 시도할 예산이 남지 않았다. 이 상한 안에 안 끝나면
// 빠르게 실패 확정 → 남은 예산으로 ⓔ frames 폴백을 태운다.
export const RELAY_EVIDENCE_BUDGET_MS = 2_500;
// ⓔ frames 폴백 조회 상한 — 우리 DB(game_relay_frames) 조회라 짧게 유계.
export const FRAMES_FALLBACK_BUDGET_MS = 1_200;
// frames 'live' 프레임의 카운트/주자/투타 사용 허용 age. content-only 발행이라 무변경 구간엔
// 프레임이 없지만, 볼카운트는 수십 초면 낡으므로 최근 프레임일 때만 쓴다.
export const FRAMES_FALLBACK_COUNT_MAX_AGE_MS = 45_000;
// frames 점수 사용 허용 age. 점수는 단조 전진 가드(schedule 이상일 때만)와 결합돼
// 낡은 프레임이 점수를 되감을 수 없어 카운트보다 창을 넓게 잡는다.
export const FRAMES_FALLBACK_SCORE_MAX_AGE_MS = 10 * 60_000;
const SOURCE_SETTLE_RESERVE_MS = 100;

async function runSourceBeforeDeadline<T>(
  task: (signal: AbortSignal) => Promise<T>,
  deadlineAtMs: number,
): Promise<T> {
  const remainingMs = deadlineAtMs - Date.now();
  if (remainingMs <= SOURCE_SETTLE_RESERVE_MS) {
    throw new Error("live_games_settle_budget_exhausted");
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("live games source deadline", "AbortError")),
    remainingMs - SOURCE_SETTLE_RESERVE_MS,
  );
  try {
    // Await the raw operation itself. A Promise.race deadline wrapper can
    // reject while fetch/PostgREST abort cleanup remains active.
    return await task(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export type LiveGamesSource = "kbo" | "naver" | "none";

export type LiveGamesTrace = {
  source: LiveGamesSource;
  stage: "kbo" | "kbo-empty-confirmed" | "kbo-offday-confirmed" | "naver" | "dual-fail";
  sourceAtMs: number;
  fetchedAtMs: number;
  deadlineAtMs: number;
  // relay enrich 관측(삼순 2026-08-28 분리 선배포) — 콘솔 로그와 동일한 enrichObs 를
  // 응답 JSON 까지 올려 tail 가시성과 무관하게 mode B 판독이 가능하게 한다.
  // 항목 형식: "<gameId>:score-src=relay|schedule" | "<gameId>:relay-failed" | "<gameId>:deadline-cut".
  // Naver-primary 경로에서만 채워진다(failover 로 KBO-primary 로 넘어가면 부재).
  enrichObs?: string[];
};

type NaverLiveEvidence = {
  hasRealPlay: boolean;
  // relay currentGameState 의 점수(homeScore/awayScore) — 중계 한 줄·볼카운트와 같은 relay
  // 피드라 schedule 피드(fetchNaverGames)보다 신선하다. 없으면(첫 투구 전 등) null.
  awayScore: number | null;
  homeScore: number | null;
  balls: number;
  strikes: number;
  outs: number;
  runner1b: boolean;
  runner2b: boolean;
  runner3b: boolean;
  runner1bOrder: number;
  runner2bOrder: number;
  runner3bOrder: number;
  /** relay currentGameState pitcher/batter pcode → 라인업 이름 해석(실패 시 ""). */
  currentPitcher: string;
  currentBatter: string;
};

type NaverLiveEvidenceFetcher = (
  gameId: string,
  signal: AbortSignal,
  srId?: string,
) => Promise<NaverLiveEvidence>;

/**
 * ⓔ frames 폴백 상태 — relay-live-publisher 가 game_relay_frames 에 적재한 최신 'live'
 * 프레임(/api/game-live 응답)에서 뽑은 해당 경기 스냅샷. 직접 Naver relay 조회가 실패한
 * 틱에서 stale schedule 점수 대신 쓸 수 있는 2차 신선 소스다(퍼블리셔 cron 이 3초 tick
 * 으로 따로 돌고 있어, warmup 의 relay 실패와 퍼블리셔의 성공은 독립).
 */
export type RelayFramesFallback = {
  /** 프레임 age(ms). content-only 발행이라 age 는 "마지막 변경 이후 경과"에 가깝다. */
  ageMs: number;
  awayScore: number | null;
  homeScore: number | null;
  balls: number;
  strikes: number;
  outs: number;
  runner1b: boolean;
  runner2b: boolean;
  runner3b: boolean;
  runner1bOrder: number;
  runner2bOrder: number;
  runner3bOrder: number;
  currentPitcher: string;
  currentBatter: string;
};

export type RelayFramesFallbackFetcher = (
  gameId: string,
  signal: AbortSignal,
) => Promise<RelayFramesFallback | null>;

/**
 * 기본 frames 폴백 구현 — game_relay_frames 최신 'live' 프레임 1건(bounded)에서 해당
 * 경기를 뽑는다. supabase admin 은 호출 시점 dynamic import(모듈 로드 시 싱글톤 env 요구
 * 없음 — 스모크가 이 모듈을 env 스텁만으로 import 할 수 있게).
 */
export async function fetchRelayFramesFallbackFromDb(
  gameId: string,
  signal: AbortSignal,
): Promise<RelayFramesFallback | null> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin");
  // query-guard: bounded -- 단일 game_id 의 최신 'live' 프레임 1건만(limit 1, id desc 인덱스 사용).
  const { data, error } = await getSupabaseAdmin()
    .from("game_relay_frames")
    .select("payload, created_at")
    .eq("game_id", gameId)
    .eq("kind", "live")
    .order("id", { ascending: false })
    .limit(1)
    .abortSignal(signal);
  if (error || !data || data.length === 0) return null;
  const row = data[0] as { payload: unknown; created_at: string };
  const createdAtMs = Date.parse(row.created_at);
  if (!Number.isFinite(createdAtMs)) return null;
  const games = (row.payload as { data?: { games?: unknown[] } } | null)?.data?.games;
  if (!Array.isArray(games)) return null;
  const g = games.find(
    (x) => (x as { gameId?: unknown }).gameId === gameId,
  ) as Record<string, unknown> | undefined;
  // live 프레임인데 이 경기가 live 가 아니면(종료 직후 등) 폴백 부적격 — fail-close.
  if (!g || g.status !== "live") return null;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    ageMs: Math.max(0, Date.now() - createdAtMs),
    awayScore: num(g.awayScore),
    homeScore: num(g.homeScore),
    balls: num(g.balls) ?? 0,
    strikes: num(g.strikes) ?? 0,
    outs: num(g.outs) ?? 0,
    runner1b: g.runner1b === true,
    runner2b: g.runner2b === true,
    runner3b: g.runner3b === true,
    runner1bOrder: num(g.runner1bOrder) ?? 0,
    runner2bOrder: num(g.runner2bOrder) ?? 0,
    runner3bOrder: num(g.runner3bOrder) ?? 0,
    currentPitcher: typeof g.currentPitcher === "string" ? g.currentPitcher : "",
    currentBatter: typeof g.currentBatter === "string" ? g.currentBatter : "",
  };
}

/**
 * frames 폴백 병합(순수 — 게이트가 직접 태운다).
 * - 점수: age ≤ SCORE_MAX_AGE + 양측 모두 schedule 이상 + 한쪽이라도 전진일 때만 사용
 *   (단조 가드 — 낡은 프레임이 점수를 되감는 경로를 원리적으로 차단).
 * - 카운트/주자/투타: age ≤ COUNT_MAX_AGE 인 최근 프레임일 때만(낡은 볼카운트는 무정보보다 나쁨).
 *   includeCounts=false 면 점수만 병합(직접 evidence 성공·점수만 null 인 틱 — 카운트는 evidence 가 더 신선).
 */
export function applyRelayFramesFallback(
  game: KboGame,
  fallback: RelayFramesFallback,
  opts: { includeCounts: boolean },
): { game: KboGame; scoreFromFrames: boolean } {
  const baseAway = game.awayScore ?? 0;
  const baseHome = game.homeScore ?? 0;
  const scoreFromFrames =
    fallback.ageMs <= FRAMES_FALLBACK_SCORE_MAX_AGE_MS
    && fallback.awayScore !== null
    && fallback.homeScore !== null
    && fallback.awayScore >= baseAway
    && fallback.homeScore >= baseHome
    && (fallback.awayScore > baseAway || fallback.homeScore > baseHome);
  let out = game;
  if (scoreFromFrames) {
    out = { ...out, awayScore: fallback.awayScore, homeScore: fallback.homeScore };
  }
  if (opts.includeCounts && fallback.ageMs <= FRAMES_FALLBACK_COUNT_MAX_AGE_MS) {
    out = {
      ...out,
      balls: fallback.balls,
      strikes: fallback.strikes,
      outs: fallback.outs,
      runnersOn: {
        first: fallback.runner1b,
        second: fallback.runner2b,
        third: fallback.runner3b,
      },
      runnerOrders: {
        first: fallback.runner1bOrder,
        second: fallback.runner2bOrder,
        third: fallback.runner3bOrder,
      },
      currentPitcher: fallback.currentPitcher || out.currentPitcher,
      currentBatter: fallback.currentBatter || out.currentBatter,
    };
  }
  return { game: out, scoreFromFrames };
}

function safeCount(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? "0"), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

// relay 점수는 없을 수 있으므로 0 대신 null 로 구분(schedule 점수를 0 으로 덮어쓰지 않게).
function safeScoreOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function naverRunnerOrder(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return 0;
  return parsed <= 9 ? parsed : NAVER_UNKNOWN_RUNNER_ORDER;
}

type NaverRelayLineupSide = {
  batter?: Array<{ pcode?: unknown; name?: unknown }>;
  pitcher?: Array<{ pcode?: unknown; name?: unknown }>;
};

/**
 * Naver schedule의 STARTED는 첫 투구 전에도 1회초 0:0으로 바뀐다.
 * relay에 실제 투구 식별자/투구번호가 생긴 뒤에만 downstream live로 노출한다.
 *
 * inning=1 요청이어도 top-level textRelayData.currentGameState 는 항상 "지금" 상태
 * (볼카운트·주자·현재 투수/타자 pcode)를 담고(2026-07-30 4회초 경기 inning=1 실측),
 * awayLineup/homeLineup 에서 pcode→이름을 해석할 수 있어 한 번의 호출로
 * 첫 투구 검증 + live 카운트/매치업 enrichment 를 모두 처리한다.
 */
export async function fetchNaverLiveEvidence(
  gameId: string,
  signal: AbortSignal,
  srId?: string,
): Promise<NaverLiveEvidence> {
  const naverId = await resolveNaverGameId(gameId, { srId, signal });
  const response = await fetch(
    `https://api-gw.sports.naver.com/schedule/games/${naverId}/relay?inning=1`,
    {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; KboEveryday/1.0)" },
      cache: "no-store",
      signal,
    },
  );
  if (!response.ok) throw new Error(`Naver relay HTTP ${response.status}`);
  const json = await response.json();
  const relayData = json?.result?.textRelayData ?? {};
  const relays = Array.isArray(relayData.textRelays) ? relayData.textRelays : [];
  const options = relays.flatMap((relay: { textOptions?: unknown[] }) =>
    Array.isArray(relay?.textOptions) ? relay.textOptions : []
  ) as Array<{
    seqno?: number;
    pitchNum?: number;
    ptsPitchId?: string;
    currentGameState?: Record<string, unknown>;
  }>;
  const actualPlay = options
    .filter((option) => (
      (typeof option.pitchNum === "number" && option.pitchNum > 0)
      || (typeof option.ptsPitchId === "string" && option.ptsPitchId.length > 0)
    ))
    .sort((a, b) => (b.seqno ?? 0) - (a.seqno ?? 0));
  // 현재 상태는 top-level currentGameState 우선(가장 최신), 없으면 최신 투구 옵션의 것.
  const topLevelState = (relayData.currentGameState ?? null) as Record<string, unknown> | null;
  const state = (
    topLevelState ?? actualPlay[0]?.currentGameState ?? {}
  ) as Record<string, unknown>;
  const roster: Array<{ pcode?: unknown; name?: unknown }> = [];
  for (const side of [relayData.awayLineup, relayData.homeLineup] as Array<NaverRelayLineupSide | undefined>) {
    if (Array.isArray(side?.batter)) roster.push(...side.batter);
    if (Array.isArray(side?.pitcher)) roster.push(...side.pitcher);
  }
  const nameByPcode = (pcode: unknown): string => {
    const key = String(pcode ?? "").trim();
    if (!key || key === "0") return "";
    const hit = roster.find((p) => String(p?.pcode ?? "").trim() === key);
    return typeof hit?.name === "string" ? hit.name.trim() : "";
  };
  const runner1bOrder = naverRunnerOrder(state.base1);
  const runner2bOrder = naverRunnerOrder(state.base2);
  const runner3bOrder = naverRunnerOrder(state.base3);
  return {
    hasRealPlay: actualPlay.length > 0,
    // 점수는 top-level currentGameState 에서만 취한다(#1311 삼순 B②). actualPlay[0] 폴백은
    // relay?inning=1 의 1회 투구라 8회 경기에 1회 점수(0:0)를 실을 수 있어 점수 override 오염이 된다.
    // top-level 부재 → null → enrich 에서 schedule 점수 유지(count/base/투타는 기존대로 state 폴백 허용).
    awayScore: safeScoreOrNull(topLevelState?.awayScore),
    homeScore: safeScoreOrNull(topLevelState?.homeScore),
    balls: safeCount(state.ball),
    strikes: safeCount(state.strike),
    outs: safeCount(state.out),
    runner1b: runner1bOrder > 0,
    runner2b: runner2bOrder > 0,
    runner3b: runner3bOrder > 0,
    runner1bOrder,
    runner2bOrder,
    runner3bOrder,
    currentPitcher: nameByPcode(state.pitcher),
    currentBatter: nameByPcode(state.batter),
  };
}

function hasSchedulePlayEvidence(game: KboGame): boolean {
  if (game.status !== "live") return true;
  return (
    game.inning > 1
    || !game.isTop
    || (game.awayScore ?? 0) > 0
    || (game.homeScore ?? 0) > 0
  );
}

export function naverGameToRaw(game: KboGame): KboRawGame {
  const state = game.status === "live"
    ? "2"
    : game.status === "final"
      ? "3"
      : game.status === "cancelled"
        ? "4"
        : "1";
  return {
    G_ID: game.gameId,
    SR_ID: game.srId,
    G_DT: game.date,
    G_TM: game.time,
    S_NM: game.stadium,
    AWAY_ID: game.gameId.slice(8, 10),
    HOME_ID: game.gameId.slice(10, 12),
    AWAY_NM: game.awayName,
    HOME_NM: game.homeName,
    T_SCORE_CN: game.awayScore == null ? "" : String(game.awayScore),
    B_SCORE_CN: game.homeScore == null ? "" : String(game.homeScore),
    GAME_INN_NO: game.inning,
    GAME_TB_SC: game.isTop ? "T" : "B",
    GAME_STATE_SC: state,
    CANCEL_SC_ID: game.status === "cancelled" ? "1" : "0",
    T_PIT_P_NM: game.awayStarterName,
    B_PIT_P_NM: game.homeStarterName,
    W_PIT_P_NM: game.winPitcher,
    L_PIT_P_NM: game.losePitcher,
    SV_PIT_P_NM: game.savePitcher,
    STRIKE_CN: game.strikes,
    BALL_CN: game.balls,
    OUT_CN: game.outs,
    B1_BAT_ORDER_NO: game.runnerOrders?.first
      ?? (game.runnersOn.first ? NAVER_UNKNOWN_RUNNER_ORDER : 0),
    B2_BAT_ORDER_NO: game.runnerOrders?.second
      ?? (game.runnersOn.second ? NAVER_UNKNOWN_RUNNER_ORDER : 0),
    B3_BAT_ORDER_NO: game.runnerOrders?.third
      ?? (game.runnersOn.third ? NAVER_UNKNOWN_RUNNER_ORDER : 0),
    B_P_NM: game.isTop ? game.currentPitcher : game.currentBatter,
    T_P_NM: game.isTop ? game.currentBatter : game.currentPitcher,
    T_RANK_NO: game.awayRank,
    B_RANK_NO: game.homeRank,
  };
}

/**
 * Naver schedule 게임 목록을 relay currentGameState 로 보강해 KboRawGame[] 로 변환한다.
 * - live 경기: 볼카운트/주자/현재 투타를 relay 로 채운다(schedule 은 스코어/이닝만 줌).
 * - 1회초 0:0(스케줄 증거 없음) + relay 에 실제 투구 없음 → scheduled 로 강등(가짜 live 방지).
 * - relay 조회 실패는 per-game fail-soft(그 경기 카운트만 zero/empty, live 유지).
 * fetchKboLiveGames(Naver failover)와 fetchLiveGamesNaverPrimary 가 공유한다.
 */
async function enrichNaverLiveGames(
  games: KboGame[],
  absoluteDeadlineAtMs: number,
  fetchNaverEvidenceImpl: NaverLiveEvidenceFetcher,
  // 점수를 relay(evidence)로 override 할지 — Naver-primary(warmup) 경로만 true(#1311 삼순 P1 스코프).
  // fetchKboLiveGames failover 는 false(기본값) → watchdog·관제 등 공유 소비자는 기존 동작 유지.
  overrideScoreFromRelay = false,
  // 관측 수집기(optional) — 호출자가 넘기면 콘솔과 동일한 enrichObs 항목을 여기에도 받는다.
  obsOut?: string[],
  // ⓔ frames 폴백(optional) — override(Naver-primary/warmup) 경로에서만 주입된다.
  // relay evidence 실패·점수 null 틱에 stale schedule 점수 대신 game_relay_frames 를 쓴다.
  fetchFramesFallbackImpl?: RelayFramesFallbackFetcher,
): Promise<KboRawGame[]> {
  // relay enrich 관측(삼순 2026-08-27 재리뷰 — "조용한 schedule 폴백" 사각지대 폐쇄):
  // per-game relay 실패/deadline 잘림과 이번 틱 점수 출처(relay|schedule)를 카운트해
  // 로그로 남긴다. stale-equal(mode B) 발생 여부를 다음 라이브에서 즉시 판정하는 재료.
  const enrichObs: string[] = [];
  const observedAtMs = Date.now();
  const agreedScores = new Map<string, { away: number; home: number }>();
  const directRelayGames = new Set<string>();
  const verifiedGames = await Promise.all(games.map(async (game) => {
    if (game.status !== "live") return game;
    // 1회초 0:0(스케줄 증거 없음)만 첫 투구 검증 대상. 그 외 live 는 relay 조회가
    // 실패해도 live 유지(카운트만 zero/empty 유지, per-game fail-soft).
    const needsFirstPitchCheck = !hasSchedulePlayEvidence(game);
    const evidenceRemainingMs = absoluteDeadlineAtMs - Date.now();
    if (evidenceRemainingMs <= 0) {
      enrichObs.push(`${game.gameId}:deadline-cut`);
      return needsFirstPitchCheck ? { ...game, status: "scheduled" as const } : game;
    }
    // ⓔ frames 폴백 시도(보조 함수) — 실패는 삼킨다(per-game fail-soft 유지).
    // 반환: 폴백 적용 결과 게임(미적용 시 원본) + 점수 출처 표식.
    const tryFramesFallback = async (
      base: KboGame,
      includeCounts: boolean,
    ): Promise<{ game: KboGame; scoreFromFrames: boolean }> => {
      if (!fetchFramesFallbackImpl) return { game: base, scoreFromFrames: false };
      try {
        const fallback = await runSourceBeforeDeadline(
          (signal) => fetchFramesFallbackImpl(base.gameId, signal),
          Math.min(absoluteDeadlineAtMs, Date.now() + FRAMES_FALLBACK_BUDGET_MS),
        );
        if (!fallback) return { game: base, scoreFromFrames: false };
        return applyRelayFramesFallback(base, fallback, { includeCounts });
      } catch {
        return { game: base, scoreFromFrames: false };
      }
    };
    try {
      // ⓓ relay 보호 예산 — evidence 조회는 절대 deadline 이 아니라 per-game 상한 안에서만.
      // relay 열화 시 빠르게 실패 확정하고 남은 예산으로 frames 폴백을 태운다.
      const evidence = await runSourceBeforeDeadline(
        (signal) => fetchNaverEvidenceImpl(game.gameId, signal, game.srId),
        Math.min(absoluteDeadlineAtMs, Date.now() + RELAY_EVIDENCE_BUDGET_MS),
      );
      if (needsFirstPitchCheck && !evidence.hasRealPlay) {
        return { ...game, status: "scheduled" as const };
      }
      // Naver schedule 은 볼카운트/주자/현재 투타를 안 줌 → relay currentGameState 로
      // 모든 live 경기를 보강해 경기방·LA·위젯이 경기 내내 0/0/0 으로 굳는 걸 막는다
      // (삼순 2차 리뷰 P0).
      // 점수 출처 관측(삼순 재리뷰2): relay 성공이어도 top-level 점수가 null 이면 schedule
      // 점수가 조용히 쓰인다 — mode B(stale-equal) 판정의 결정 재료라 반드시 기록한다.
      let scheduleBase = game;
      if (overrideScoreFromRelay) {
        const usedRelay = evidence.awayScore !== null && evidence.homeScore !== null;
        if (!usedRelay) {
          // ⓔ evidence 성공이지만 top-level 점수 부재 → schedule 점수로 남기 전에 frames 점수를
          // 시도한다(카운트는 방금 받은 evidence 가 더 신선하므로 점수만 — includeCounts=false).
          const fb = await tryFramesFallback(game, false);
          scheduleBase = fb.game;
          enrichObs.push(
            `${game.gameId}:score-src=${fb.scoreFromFrames ? "frames" : "schedule"}`,
          );
        } else {
          enrichObs.push(`${game.gameId}:score-src=relay`);
          if (evidence.hasRealPlay && Number.isInteger(evidence.awayScore) && Number.isInteger(evidence.homeScore) &&
              evidence.awayScore! >= 0 && evidence.homeScore! >= 0) directRelayGames.add(game.gameId);
          if (evidence.hasRealPlay && game.awayScore === evidence.awayScore && game.homeScore === evidence.homeScore) {
            agreedScores.set(game.gameId, { away: evidence.awayScore!, home: evidence.homeScore! });
          }
        }
      }
      return {
        ...scheduleBase,
        // 근본 수정(#1311 삼순 근본질문): 점수도 relay(중계·카운트와 같은 신선 top-level 피드)에서 뽑는다.
        // schedule 점수가 relay 보다 느린 구간에서 "중계 최신 + 점수 stale" 재발 방지. relay 점수 부재시 schedule 유지.
        // Naver-primary 경로만 override(공유 failover 경로는 기존대로 schedule 점수 — 삼순 P1 스코프).
        // relay 점수 부재 시 폴백 기준은 scheduleBase — ⓔ frames 폴백이 점수를 반영했으면 그 값이 살아야 한다.
        awayScore: overrideScoreFromRelay ? (evidence.awayScore ?? scheduleBase.awayScore) : game.awayScore,
        homeScore: overrideScoreFromRelay ? (evidence.homeScore ?? scheduleBase.homeScore) : game.homeScore,
        balls: evidence.balls,
        strikes: evidence.strikes,
        outs: evidence.outs,
        runnersOn: {
          first: evidence.runner1b,
          second: evidence.runner2b,
          third: evidence.runner3b,
        },
        runnerOrders: {
          first: evidence.runner1bOrder,
          second: evidence.runner2bOrder,
          third: evidence.runner3bOrder,
        },
        currentPitcher: evidence.currentPitcher || game.currentPitcher,
        currentBatter: evidence.currentBatter || game.currentBatter,
      };
    } catch {
      enrichObs.push(`${game.gameId}:relay-failed`);
      if (needsFirstPitchCheck) return { ...game, status: "scheduled" as const };
      // ⓔ relay 실패 틱 — stale schedule 점수로 발사하기 전에 frames(퍼블리셔가 3초 tick 으로
      // 따로 적재한 2차 신선 소스)를 시도한다. 카운트/주자/투타도 evidence 가 없으므로
      // 최근 프레임이면 함께 적용(includeCounts=true).
      if (overrideScoreFromRelay) {
        const fb = await tryFramesFallback(game, true);
        enrichObs.push(
          `${game.gameId}:score-src=${fb.scoreFromFrames ? "frames" : "schedule"}`,
        );
        return fb.game;
      }
      return game;
    }
  }));
  // 점수 출처 로깅 — override 경로에서 relay 점수가 실제로 쓰였는지(relay) schedule 로
  // 남았는지(schedule)를 틱마다 남긴다. relay-failed/deadline-cut 은 위에서 push 됨.
  if (enrichObs.length > 0) {
    console.log(`[naver-enrich] override=${overrideScoreFromRelay} ${enrichObs.join(" ")}`);
  }
  obsOut?.push(...enrichObs);
  return verifiedGames.map((game) => {
    const raw = naverGameToRaw(game);
    recordLiveScoreObservation(raw, directRelayGames.has(game.gameId), observedAtMs);
    const agreement = agreedScores.get(game.gameId);
    if (agreement) recordLiveScoreAgreement(raw, agreement.away, agreement.home, observedAtMs);
    return raw;
  });
}

/**
 * 서버 알림/Live Activity용 라이브 스코어보드.
 * KBO를 짧게 시도한 뒤 HTTP/network/schema 실패면 남은 deadline 안에서 Naver로
 * failover한다. 두 소스 모두 실패한 ok:false는 정상 "경기 0"과 구분한다.
 */
async function fetchKboLiveGamesUnfiltered(
  date: string,
  deadlineAtMs?: number,
  fetchImpl: typeof fetch = fetch,
  fetchNaverImpl: typeof fetchNaverGames = fetchNaverGames,
  fetchNaverEvidenceImpl: NaverLiveEvidenceFetcher = fetchNaverLiveEvidence,
  requiredGameId?: string,
  discoveryOptions?: { kboBudgetMs?: number; observe?: (event: { source: string; outcome: string; elapsedMs: number }) => void },
): Promise<{
  ok: boolean;
  games: KboRawGame[];
  trace: LiveGamesTrace;
}> {
  const sourceAtMs = Date.now();
  const observe = (source: string, outcome: string, startedAt: number) => {
    discoveryOptions?.observe?.({ source, outcome, elapsedMs: Date.now() - startedAt });
  };
  const kboBudgetMs = discoveryOptions?.kboBudgetMs ?? KBO_PRIMARY_BUDGET_MS;
  const absoluteDeadlineAtMs = deadlineAtMs ?? sourceAtMs + 5_000;
  // A bare empty scoreboard can be degraded. Require either a successful KBO
  // calendar gap witness or the existing Naver cross-check before accepting it.
  let kboEmptyResult: {
    ok: true;
    games: KboRawGame[];
    trace: LiveGamesTrace;
  } | null = null;
  try {
    const kboDeadlineAtMs = Math.min(
        absoluteDeadlineAtMs,
      Date.now() + kboBudgetMs,
    );
    const result = await runSourceBeforeDeadline(
      async (signal) => {
        const response = await fetchImpl(`${KBO_MAIN}/GetKboGameList`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": KBO_BROWSER_UA,
            "Referer": "https://www.koreabaseball.com/Schedule/ScoreBoard.aspx",
          },
          body: `leId=1&srId=0,1,3,4,5,7,8,9&date=${date}`,
          cache: "no-store",
          signal,
        });
        return {
          response,
          json: response.ok ? await response.json() : null,
        };
      },
      kboDeadlineAtMs,
    );
    observe("kbo-http", String(result.response.status), sourceAtMs);
    if (result.response.ok) {
      const games = parseKboGameListPayload(result.json);
      observe("kbo-schema", games === null ? "invalid" : games.length ? "games" : "empty", sourceAtMs);
      const fetchedAtMs = Date.now();
      if (
        games !== null
        && games.length > 0
        && (!requiredGameId || games.some(game => game.G_ID === requiredGameId))
      ) {
        return {
          ok: true,
          games,
          trace: {
            source: "kbo",
            stage: "kbo",
            sourceAtMs,
            fetchedAtMs,
            deadlineAtMs: absoluteDeadlineAtMs,
          },
        };
      }
      if (games !== null) {
        // Targeted consumers must not treat "other games exist, requested game absent"
        // as authoritative absence; keep the KBO result only as a fallback after Naver witness.
        kboEmptyResult = {
          ok: true,
          games,
          trace: {
            source: "kbo",
            stage: "kbo-empty-confirmed",
            sourceAtMs,
            fetchedAtMs,
            deadlineAtMs: absoluteDeadlineAtMs,
          },
        };
        // A successful empty scoreboard plus an independent KBO calendar gap
        // proves an off day without depending on the blocked Naver endpoint.
        // Never run this path on HTTP/schema failure, partial games, or a
        // targeted game lookup. Unknown calendar evidence retains failover.
        if (games.length === 0 && !requiredGameId && result.json?.code === "100") {
          const confirmed = await runSourceBeforeDeadline(
            signal => confirmKboOffday(date, signal, fetchImpl),
            Math.min(absoluteDeadlineAtMs, Date.now() + KBO_PRIMARY_BUDGET_MS),
          );
          if (confirmed) return {
            ...kboEmptyResult,
            trace: { ...kboEmptyResult.trace, stage: "kbo-offday-confirmed", fetchedAtMs: Date.now() },
          };
        }
      }
    }
  } catch (error) {
    observe("kbo", error instanceof Error && error.name === "AbortError" ? "deadline" : "fetch-or-parse-failed", sourceAtMs);
    // Naver failover below.
  }

  const naverStartedAt = Date.now();
  try {
    const games = await runSourceBeforeDeadline(
      (signal) => fetchNaverImpl(date, undefined, { signal }),
      absoluteDeadlineAtMs,
    );
    observe("naver", "schedule-ok", naverStartedAt);
    // KBO empty 는 Naver 도 무경기일 때만 인정. Naver 에 경기가 있으면 KBO soft-empty
    // 로 보고 Naver 결과를 사용한다(서비스 전체 블랙홀 방지).
    if (kboEmptyResult && games.length === 0) return kboEmptyResult;
    const rawGames = await enrichNaverLiveGames(
      games,
      absoluteDeadlineAtMs,
      fetchNaverEvidenceImpl,
    );
    return {
      ok: true,
      games: rawGames,
      trace: {
        source: "naver",
        stage: "naver",
        sourceAtMs,
        fetchedAtMs: Date.now(),
        deadlineAtMs: absoluteDeadlineAtMs,
      },
    };
  } catch (error) {
    observe("naver", error instanceof Error && error.name === "AbortError" ? "deadline" : "fetch-or-budget-failed", naverStartedAt);
    // KBO calendar로 확인하지 못한 soft-empty는 Naver가 무경기를 정상 확인한 경우에만
    // authoritative로 인정한다. Naver 확인 자체가 실패하면 dual-source 불확실이므로
    // ok:false fail-close — soft-empty가 검증 없이 정상 무경기로 둔갑해 watchdog이
    // 0경기 blackhole에 빠지는 경로를 차단한다(삼순 3차 리뷰 P0).
    return {
      ok: false,
      games: [],
      trace: {
        source: "none",
        stage: "dual-fail",
        sourceAtMs,
        fetchedAtMs: Date.now(),
        deadlineAtMs: absoluteDeadlineAtMs,
      },
    };
  }
}

/**
 * Naver primary 게임에 KBO 준정적 필드(선발·승패투·세이브·순위)만 오버레이한다.
 * 이 필드들은 경기 상태와 무관(status-independent)하게 변하지 않아 KBO 값을 썬도 유령 상태
 * 섞임(#1311 B②)이 안 생긴다. 점수·이닝·카운트·주자 등 라이브 축은 Naver 값을 그대로 둔다.
 * Naver 값이 비어있을(선발 미확정 등) 때만 KBO 값으로 채운다 — scheduled 카드가 선발을 잃지 않게.
 */
function overlayKboQuasiStatic(naverBase: KboGame[], kboGames: KboGame[]): KboGame[] {
  const kboById = new Map(kboGames.map((g) => [g.gameId, g]));
  return naverBase.map((base) => {
    const k = kboById.get(base.gameId);
    if (!k) return base;
    // 승/패/세이브 투수는 양쪽 final 일 때만 실는다(games-user-facing 과 동일 규칙 — P2).
    // 선발/순위는 status 무관 준정적 필드라 항상 오버레이.
    const bothFinal = base.status === "final" && k.status === "final";
    return {
      ...base,
      awayStarterName: base.awayStarterName || k.awayStarterName,
      homeStarterName: base.homeStarterName || k.homeStarterName,
      winPitcher: bothFinal ? (base.winPitcher || k.winPitcher) : base.winPitcher,
      losePitcher: bothFinal ? (base.losePitcher || k.losePitcher) : base.losePitcher,
      savePitcher: bothFinal ? (base.savePitcher || k.savePitcher) : base.savePitcher,
      awayRank: base.awayRank || k.awayRank,
      homeRank: base.homeRank || k.homeRank,
    };
  });
}

/**
 * Live Activity 카드·위젯용 Naver-primary 라이브 스코어보드.
 * 앱 화면(games-user-facing)과 동일하게 Naver 를 primary 로 쓴다 — KBO 스코어보드가
 * 200 OK 이면서 점수만 stale 인 구간에서도 카드가 밀리지 않게 한다.
 * (fetchKboLiveGames 는 KBO-primary — KBO 200 이면 Naver 를 아예 안 보므로 soft-lag 에 취약.)
 *
 * 순서: Naver schedule(bounded) → relay evidence 보강 → naverGameToRaw.
 * Naver schedule 이 실패하거나 무경기(빈 배열)면 fetchKboLiveGames(KBO-primary +
 * 자체 Naver failover + soft-empty 교차확인)로 위임한다. 두 소스 모두 실패 ok:false.
 *
 * ⚠️ 이 변형은 warmup cron(LA broadcast·iOS/Android 위젯·점수알림·시작감지) 전용.
 * game-start-watchdog·admin 관제 등 다른 소비자는 fetchKboLiveGames(KBO-primary) 그대로.
 */
async function fetchLiveGamesNaverPrimaryUnfiltered(
  date: string,
  deadlineAtMs?: number,
  fetchImpl: typeof fetch = fetch,
  fetchNaverImpl: typeof fetchNaverGames = fetchNaverGames,
  fetchNaverEvidenceImpl: NaverLiveEvidenceFetcher = fetchNaverLiveEvidence,
  fetchKboGamesImpl: typeof fetchKboGamesOnly = fetchKboGamesOnly,
  // ⓔ frames 폴백 seam — 기본은 game_relay_frames DB 조회. 게이트는 스텁 주입.
  fetchFramesFallbackImpl: RelayFramesFallbackFetcher = fetchRelayFramesFallbackFromDb,
): Promise<{
  ok: boolean;
  games: KboRawGame[];
  trace: LiveGamesTrace;
}> {
  const sourceAtMs = Date.now();
  const absoluteDeadlineAtMs = deadlineAtMs ?? sourceAtMs + 5_000;
  try {
    const naverDeadlineAtMs = Math.min(
      absoluteDeadlineAtMs,
      Date.now() + NAVER_PRIMARY_BUDGET_MS,
    );
    const kboEnrichDeadlineAtMs = Math.min(
      absoluteDeadlineAtMs,
      Date.now() + KBO_ENRICH_BUDGET_MS,
    );
    // Naver(primary, live 상태) + KBO(준정적 enrich)를 병렬 호출. 앱 games-user-facing 과
    // 동일 철학 — KBO enrich 는 비차단이라 실패해도 Naver-only 로 진행.
    const [naverResult, kboResult] = await Promise.allSettled([
      runSourceBeforeDeadline(
        (signal) => fetchNaverImpl(date, undefined, { signal }),
        naverDeadlineAtMs,
      ),
      runSourceBeforeDeadline(
        (signal) => fetchKboGamesImpl(date, undefined, { signal }),
        kboEnrichDeadlineAtMs,
      ),
    ]);
    // Naver schedule 실패/무경기 → KBO-primary(soft-empty 교차확인 포함)로 위임.
    if (naverResult.status !== "fulfilled" || naverResult.value.length === 0) {
      return fetchKboLiveGamesUnfiltered(
        date,
        deadlineAtMs,
        fetchImpl,
        fetchNaverImpl,
        fetchNaverEvidenceImpl,
      );
    }
    const enrichedBase = kboResult.status === "fulfilled"
      ? overlayKboQuasiStatic(naverResult.value, kboResult.value)
      : naverResult.value;
    const enrichObs: string[] = [];
    const rawGames = await enrichNaverLiveGames(
      enrichedBase,
      absoluteDeadlineAtMs,
      fetchNaverEvidenceImpl,
      true, // Naver-primary — 점수도 relay 로 override(warmup 한정 스코프)
      enrichObs,
      fetchFramesFallbackImpl, // ⓔ relay 실패·점수 null 틱의 frames 폴백(warmup 한정)
    );
    return {
      ok: true,
      games: rawGames,
      trace: {
        source: "naver",
        stage: "naver",
        sourceAtMs,
        fetchedAtMs: Date.now(),
        deadlineAtMs: absoluteDeadlineAtMs,
        enrichObs,
      },
    };
  } catch {
    // Naver schedule 실패 → KBO-primary fallback(자체 Naver failover 포함).
    return fetchKboLiveGamesUnfiltered(
      date,
      deadlineAtMs,
      fetchImpl,
      fetchNaverImpl,
      fetchNaverEvidenceImpl,
    );
  }
}

// Apply eligibility after every primary/fallback branch, before any LA, widget
// or game-event consumer sees the rows. A failed check is not a healthy empty day.
async function eligibleLiveResult(
  result: Awaited<ReturnType<typeof fetchKboLiveGamesUnfiltered>>, date: string, deadlineAtMs: number,
) {
  if (!result.ok) return result;
  try {
    const { filterNeededPostseasonGames } = await import("@/lib/postseason/schedule");
    const games = await filterNeededPostseasonGames(result.games, date, g => g.G_ID, deadlineAtMs);
    return { ...result, games };
  } catch {
    return { ...result, ok: false, games: [], trace: { ...result.trace, source: "none" as const, stage: "dual-fail" as const } };
  }
}

export async function fetchKboLiveGames(...args: Parameters<typeof fetchKboLiveGamesUnfiltered>) {
  const deadline = args[1] ?? Date.now() + 5000;
  const result = await fetchKboLiveGamesUnfiltered(...args);
  const startedAt = Date.now();
  const eligible = await eligibleLiveResult(result, args[0], deadline);
  if (result.ok) args[6]?.observe?.({ source: "postseason-eligibility", outcome: eligible.ok ? "ok" : "failed", elapsedMs: Date.now() - startedAt });
  return eligible;
}

export async function fetchLiveGamesNaverPrimary(...args: Parameters<typeof fetchLiveGamesNaverPrimaryUnfiltered>) {
  const deadline = args[1] ?? Date.now() + 5000;
  return eligibleLiveResult(await fetchLiveGamesNaverPrimaryUnfiltered(...args), args[0], deadline);
}
