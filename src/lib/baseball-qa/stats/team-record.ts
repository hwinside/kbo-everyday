/**
 * 구단 기록 질의 (kbo_structured — 팀 축).
 *
 * ⚠️ 이 파일이 왜 생겼는가 (하린아빠 2026-08-04 20:42 "도루 OPS가 왜 없어? / 우리가 다
 * 제공하고 있는 데이터인데" → 01:0x "이 답변도 안 내기로 했잖아", 삼순 #1100 5차 NO-GO).
 *
 * 종전 파이프라인은 `LG 지금 몇 위야?`·`LG 팀타율`을 **고정 안내문**으로 닫았다.
 * 근거는 "팀 단위 집계 정본이 없다" 였는데 **틀렸다**. Production 실측(2026-08-05 01:2x):
 *
 *   GET /api/standings     → LG ranking 3 · 55승 45패 1무 · 승률 .550 · 6.5게임차
 *   GET /api/team-records  → LG avg .270 · ops .759 · hr 92 · runs 511 · sb 65
 *                            LG era/whip/so/sv (pitching)
 *
 * 앱 화면(순위 탭·팀 기록 탭)이 이미 이 값을 그대로 보여주고 있다. 우리가 서빙하는 값을
 * 봇만 "못 답한다"고 하는 건 유저 입장에서 거짓말이다.
 *
 * 그래서 **선수 기록과 같은 계약**으로 답한다 — 조회한 원값 그대로, 계산·추정 없음,
 * 없으면 답하지 않음, LLM 미경유.
 */

import { isCulturalTopicQuestion } from "./season-record";

/** 공개 도메인 self-fetch — `VERCEL_URL` 은 배포 보호에 막힌다(served-record 와 동일 패턴). */
const PUBLIC_BASE = process.env.NEXT_PUBLIC_APP_URL || "https://keubo.fan";
const TEAM_FETCH_TIMEOUT_MS = 3_000;

/** 순위표 1행 — `/api/standings` 응답 그대로. */
export interface StandingsRow {
  teamName: string;
  teamId: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  gamesBehind: number;
  ranking: number;
  continuousGameResult?: string;
}

/** 팀 기록 1행 — `/api/team-records` batting/pitching. */
export interface TeamRecordRow {
  teamId: number;
  slug: string;
  [metric: string]: unknown;
}

export interface TeamRecordsPayload {
  season?: number;
  batting?: TeamRecordRow[];
  pitching?: TeamRecordRow[];
  /**
   * upstream 에서 **실제로 받은** 시각(ISO). `/api/team-records` 가 실어 보낸다.
   *
   * 🔴 왜 우리 시계를 쓰면 안 되는가 (삼순 2026-08-28 P0-③): 그 라우트는 upstream 이
   *   죽으면 **만료된 메모리 캐시를 200 으로** 돌려준다. 응답 수신 시각을 신선도로 쓰면
   *   몇 시간 묵은 값이 방금 값이 된다 — 200 은 신선도의 증거가 아니다.
   *   optional 인 이유는 구버전 배포·다른 소비자가 아직 안 실어보낼 수 있어서다.
   *   **부재는 0 이 아니라 "모름"** 이고, 모르면 현재를 단정하지 않는다(fail-close).
   */
  fetchedAt?: string;
}

/**
 * 답변 가능한 팀 지표.
 *
 * `source` 는 어느 엔드포인트에서 읽는지다. 여기 없는 지표는 **답하지 않는다** —
 * 특히 우승 횟수·상대전적처럼 우리가 서빙하지 않는 값은 LLM 이 지어내므로 뺀다.
 */
export const TEAM_METRICS = {
  ranking: { label: "순위", source: "standings", kind: "rank" },
  wins: { label: "승", source: "standings", kind: "count" },
  losses: { label: "패", source: "standings", kind: "count" },
  draws: { label: "무승부", source: "standings", kind: "count" },
  winRate: { label: "승률", source: "standings", kind: "rate" },
  games: { label: "경기", source: "standings", kind: "count" },
  gamesBehind: { label: "게임차", source: "standings", kind: "rate" },
  record: { label: "전적", source: "standings", kind: "record" },
  avg: { label: "팀 타율", source: "batting", kind: "rate" },
  ops: { label: "팀 OPS", source: "batting", kind: "rate" },
  hr: { label: "팀 홈런", source: "batting", kind: "count" },
  runs: { label: "팀 득점", source: "batting", kind: "count" },
  sb: { label: "팀 도루", source: "batting", kind: "count" },
  hits: { label: "팀 안타", source: "batting", kind: "count" },
  era: { label: "팀 평균자책점", source: "pitching", kind: "rate" },
  whip: { label: "팀 WHIP", source: "pitching", kind: "rate" },
  so: { label: "팀 탈삼진", source: "pitching", kind: "count" },
  sv: { label: "팀 세이브", source: "pitching", kind: "count" },
} as const;

export type TeamMetricKey = keyof typeof TEAM_METRICS;

/**
 * 질문에서 팀 지표를 뽑는다.
 *
 * ⚠️ 순서가 계약이다 — `승률`을 `승`보다, `도루`를 단독어보다 먼저 본다.
 * 선수 쪽 `resolveSeasonRecordIntent` 와 같은 이유(합성어 오탐)로 경계 regex 를 쓴다.
 */
const TEAM_RANK_PATTERN = /순위|몇\s*(?:위|등)|등수|랭킹/;
const TEAM_PATTERNS: ReadonlyArray<{ metric: TeamMetricKey; pattern: RegExp }> = [
  { metric: "record", pattern: /전적|승패(?!전)/ },
  { metric: "winRate", pattern: /승률/ },
  { metric: "ranking", pattern: TEAM_RANK_PATTERN },
  { metric: "gamesBehind", pattern: /게임\s*차|승차/ },
  { metric: "draws", pattern: /무승부|무\s*(?:몇|개)/ },
  // ⚠️ `(?<!우)` — `우승 몇 번 했어?` 가 **팀 승수**로 답해지던 회귀를 막는다.
  // 구단 우승 이력은 서사 축(LLM·RAG 담당)이지 순위표의 시즌 승수가 아니다.
  // `승리 수`·`패배 몇 번` 같은 자연어 변형까지 여기서 잡는다.
  // 라우팅(`TEAM_CONCRETE_STAT_WORDS`)만 잡고 조회가 못 잡으면 안내문으로 새어나간다 —
  // 게이트가 실제로 그 두 문장을 잡았다.
  { metric: "wins", pattern: /(?:몇\s*승(?:수)?|\d+\s*승(?:수)?|(?<!우)승수|(?<!우)승리(?:\s*수)?|(?<!우)승\s*(?:몇|개))(?!부|률|리)/ },
  { metric: "losses", pattern: /(?:몇\s*패(?:수)?|\d+\s*패(?:수)?|패수|패배(?:\s*수)?|패\s*(?:몇|개))(?!스트|션)/ },
  { metric: "era", pattern: /평균\s*자책(?:점)?|방어율|\bera\b/i },
  { metric: "whip", pattern: /\bwhip\b/i },
  { metric: "so", pattern: /탈\s*삼진|삼진/ },
  { metric: "sv", pattern: /세이브/ },
  { metric: "avg", pattern: /(?<!장)타율|타률/ },
  { metric: "ops", pattern: /\bops\b|오피에스/i },
  { metric: "hr", pattern: /홈런|홈란/ },
  { metric: "runs", pattern: /득점/ },
  { metric: "sb", pattern: /도루/ },
  { metric: "hits", pattern: /안타/ },
  { metric: "games", pattern: /경기\s*수|몇\s*경기/ },
];

/**
 * **우리가 서빙하지 않는** 팀 수치. 물으면 안내로 닫는다 — LLM 으로 보내면 지어낸다.
 *
 * 삼순 실측: `우승 몇 번?` → generic LLM 이 근거 없는 횟수를 답했다.
 * 순위·팀기록과 달리 우승 이력·상대전적은 앱이 서빙하는 값이 아니다.
 */
/** 미서빙 지표에서 "값"을 요구하는 표현. 이게 없으면 서사 질문으로 본다. */
const UNSERVED_VALUE_ASK = /몇|얼마|횟수|개수|알려|보여|어떻게\s*돼|현황|기록\s*(?:은|는|이|가)?\s*\?*$/;

const TEAM_UNSERVED_PATTERNS: ReadonlyArray<RegExp> = [
  // 우승 서사는 범위 안이지만 **횟수 질문**은 앱 정본이 없으므로 LLM으로 보내지 않는다.
  /우승/,
  // ⚠️ 2026-08-16: `맞대결` 추가. 우리는 맞대결 정본을 서빙하지 않으므로 시즌 집계로
  //   대체하면 확정 오답이다. **여기가 SSOT** — 라우팅·구단 RAG·기사 RAG 가 이 한 곳에서
  //   같은 판정을 받는다. 별도 판정기를 새로 만들면 한쪽만 고쳐져 조용히 갈라진다
  //   (이 파일 아래 `TEAM_SCORE_PATTERN` 주석의 실패 모드와 같은 축).
  /상대\s*전적|상대전|맞대전\s*전적|맞대결/,
  /관중\s*수|연봉|연봉액|몸값|순자산|연종/,
];

/**
 * **경기별 스코어** — 값 요구어 없이도 무조건 미서빙으로 닫는다.
 *
 * 순위표·팀기록은 **시즌 집계**라 "어제 몇 대 몇" 을 답할 정본이 없다.
 *
 * ⚠️ 왜 `TEAM_UNSERVED_PATTERNS`(값 요구어 동반 조건) 와 분리했는가 — 2026-08-08 실측.
 *   거기 넣었더니 `어제 LG 스코어`·`어제 LG 점수는?`·`어제 LG 승부 결과` 처럼
 *   `몇`·`알려` 가 없는 문장이 `UNSERVED_VALUE_ASK` 를 못 넘어 그대로 새었고,
 *   구단 문서 RAG 가 받아 **"서울 연고 구단이에요" 를 출처까지 달고** 내보냈다.
 *   동문서답이 근거를 입은 형태라 그냥 못 답하는 것보다 나쁘다.
 *
 *   이 명사들은 **물은 순간 답이 숫자로 확정**된다 — 값 요구어가 없어도 마찬가지다.
 *   그래서 조건을 걸지 않는다.
 *
 * ⚠️ 수치 가드를 경로별로 복사하지 않고 **이 SSOT 한 곳**에서 닫는다 —
 *   `isTeamNumericQuestion` → `isTeamRagServableQuestion` 이 이 함수를 쓰므로
 *   라우팅·구단 RAG·기사 RAG 가 한 번에 같은 판정을 받는다. 경로별 복사는 한쪽만
 *   고쳤을 때 조용히 갈라진다(#1100 에서 이미 겪은 실패 모드).
 */
const TEAM_SCORE_PATTERN = /몇\s*대\s*몇|스코어|점수|경기\s*결과|승부\s*결과/;

/**
 * 경기별 스코어를 물었는가 — **서술 표현이 붙어도 사실이 변하지 않는** 판정.
 *
 * ⚠️ 왜 별도로 내보내는가 (2026-08-08 삼순 2차 NO-GO 실측).
 *   `isTeamNumericQuestion` 은 `TEAM_DESCRIPTIVE_ASK`(`이야기`·`소개`·`유명`…)를 **먼저** 보고
 *   `false` 로 빠져나간다. 그래서 `resolveTeamRecordIntent` 가 `unserved` 로 판정해도
 *   그 호출에 도달하지 못해 우회된다:
 *     `어제 LG 스코어 이야기해줘`      → news 경로
 *     `어제 LG 몇 대 몇인지 이야기해줘` → team_rag
 *
 *   서술 표현은 **어조**일 뿐 물은 대상을 바꾸지 않는다 — "스코어 이야기해줘" 는
 *   결국 "몇 대 몇이었는지 말해달라" 다. 답이 숫자로 확정되는 건 동일하므로
 *   서술 예외보다 **앞서** 닫혀야 한다.
 */
/**
 * 스코어 **단어가 문맥으로만 쓰인** 질문 — 물은 대상이 스코어가 아니다.
 *
 * ⚠️ 왜 필요한가 (2026-08-08 삼순 3차 NO-GO 실측).
 *   `점수`·`경기 결과` 를 문맥 없이 substring 매칭했더니 반대편 과차단이 났다:
 *     `어제 LG가 점수를 못 낸 이유가 뭐야?`      → history_hold (news 여야 함)
 *     `어제 LG 경기 결과를 바꾼 결정적 장면은?`  → history_hold (news 여야 함)
 *     `LG 경기에서 점수가 같으면 연장전 규칙은?` → history_hold (공식 룰이어야 함)
 *   셋 다 `official 0 · news 0` 으로 근거 경로를 아예 안 탔다.
 *
 *   단어의 **존재**가 아니라 **질문의 대상**으로 갈라야 한다:
 *     `점수 알려줘`        → 물은 것이 점수      → 답이 숫자   → 닫는다
 *     `점수를 못 낸 이유`  → 물은 것이 이유      → 서술 가능   → 기사
 *     `점수가 같으면 규칙` → 물은 것이 규칙      → 조문 정본   → 공식 문서
 *
 *   ⚠️ 요청 동사(`알려줘`·`이야기해줘`·`소개해줘`)는 여기 넣지 않는다 — 그건 어조일 뿐
 *   물은 대상을 바꾸지 않는다(2차 NO-GO 에서 확인한 축). 진짜 의문 대상만 열거한다.
 */
const SCORE_CONTEXT_HEADS =
  /이유|원인|왜|어째서|배경|장면|과정|흐름|의미|영향|비결|비하인드|분위기|평가|규칙|룰|규정|규약|어떻게\s*되나|어떻게\s*하나/;

export function isTeamScoreQuestion(question: string): boolean {
  const normalized = question.normalize("NFKC").toLowerCase();
  // `몇 대 몇` 은 표현 자체가 스코어를 묻는다 — 문맥 예외를 두지 않는다.
  if (/몇\s*대\s*몇/.test(normalized)) return true;
  if (!TEAM_SCORE_PATTERN.test(normalized)) return false;
  // 스코어 단어가 있어도 **다른 의문 대상**이 함께 있으면 그쪽이 질문의 머리다.
  return !SCORE_CONTEXT_HEADS.test(normalized);
}

/**
 * 미서빙 주제어가 문장에 있는가 — **값 요구어 조건 없이** 본다.
 *
 * `resolveTeamRecordIntent` 는 `UNSERVED_VALUE_ASK` 와 AND 로 묶어 쓴다(서사 질문을 살리려고).
 * 그런데 **두 구단 pair 경로**는 사정이 다르다 — 이미 지표가 잡힌 상태이므로 서사가 아니고,
 * `LG와 두산 맞대결 순위` 처럼 값 요구어가 없어도 답은 수치로 확정된다.
 * 우리는 맞대결 정본을 서빙하지 않으므로 시즌 집계로 대체하면 확정 오답이다.
 *
 * ⚠️ **같은 패턴 배열(SSOT)을 재사용한다** — 별도 판정기를 새로 만들지 않는다.
 *   3차 반영에서 `isHeadToHeadQuestion` 이라는 두 번째 정규식을 세웠다가 제거했다:
 *   같은 판정을 두 곳에서 하면 한쪽만 고쳤을 때 조용히 갈라진다(이 파일의 기존 실패 모드).
 */
export function mentionsUnservedTeamTopic(question: string): boolean {
  const normalized = question.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return TEAM_UNSERVED_PATTERNS.some((pattern) => pattern.test(normalized));
}

export type TeamRecordIntent =
  | { kind: "none" }
  /** 지표는 맞는데 앱이 그 값을 서빙하지 않는다 — 안내로 닫는다. */
  | { kind: "unserved" }
  | { kind: "query"; metric: TeamMetricKey; label: string; metrics: TeamMetricKey[] };

export function resolveTeamRecordIntent(question: string): TeamRecordIntent {
  const normalized = question.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  // 미서빙 지표를 **먼저** 본다. `우승 몇 번?` 은 `몇 경기` 패턴과 닮아 순서가 밀리면
  // 엉뚱한 값을 답하게 된다.
  //
  // ⚠️ 단 **수치를 요구할 때만** 여기서 닫는다. `LG트윈스 우승` 처럼 값 요구가 없는
  // 문장은 구단 서사 질문이라 LLM 이 답해야 한다 — 여기서 닫으면 구단 과차단 회귀다
  // (게이트가 10개 구단 전부에서 실제로 잡았다).
  if (
    UNSERVED_VALUE_ASK.test(normalized) &&
    TEAM_UNSERVED_PATTERNS.some((pattern) => pattern.test(normalized))
  ) {
    return { kind: "unserved" };
  }

  // 경기별 스코어는 값 요구어 없이도 닫는다(위 상수 주석 참조).
  //
  // ⚠️ raw 패턴이 아니라 **문맥 판정을 거친 `isTeamScoreQuestion()`** 을 쓴다.
  //   raw 패턴을 직접 쓰면 `점수를 못 낸 이유`·`점수가 같으면 연장전 규칙` 까지 닫혀
  //   기사·공식 문서 경로가 죽는다(2026-08-08 삼순 3차 NO-GO 실측).
  //   판정기는 한 곳이어야 한다 — 두 군데서 각자 판단하면 반드시 갈라진다.
  if (isTeamScoreQuestion(normalized)) return { kind: "unserved" };

  // 동문서답 방지 (A안) — 질문 초점이 구단 문화·응원 의례(세레머니 등)이면 구조화 팀
  //   집계를 던지지 않고 team_rag/LLM 로 양보한다(`안타를 쳤을때 기아만의 세레머니`).
  //   시점·순위 등 스탯 스코프 오답은 이 A안 범위 밖(B 트랙).
  if (isCulturalTopicQuestion(question)) return { kind: "none" };

  // Keep every disjoint requested metric. Pattern priority still owns overlapping
  // words (e.g. 무승부 is not 승, 탈삼진 is not a second 삼진).
  const spans: Array<[number, number]> = [];
  const metrics: TeamMetricKey[] = [];
  for (const entry of TEAM_PATTERNS) {
    const matches = normalized.matchAll(new RegExp(entry.pattern.source, entry.pattern.flags + "g"));
    for (const match of matches) {
      const start = match.index!;
      const end = start + match[0].length;
      if (spans.some(([a, b]) => start < b && end > a)) continue;
      spans.push([start, end]);
      if (!metrics.includes(entry.metric)) metrics.push(entry.metric);
    }
  }
  if (!metrics.length) return { kind: "none" };
  const metric = metrics[0];
  return { kind: "query", metric, label: TEAM_METRICS[metric].label, metrics };
}

async function getJson<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEAM_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${PUBLIC_BASE}${path}`, { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 순위표 스냅샷 — 행 + **그 행을 upstream 에서 받은 시각**.
 *
 * 🔴 왜 배열이 아니라 스냅샷인가 (삼순 2026-08-28 P0-③):
 *   `/api/standings` 는 CDN 이 최대 15분(`s-maxage=300` + `stale-while-revalidate=600`)
 *   캐시한다. 응답을 받은 시각을 신선도로 쓰면 캐시된 값이 방금 값이 된다.
 *   값과 provenance 는 **별도 축**이어야 하고(M90), 그래서 함께 옮긴다.
 *   `fetchedAt` 부재는 0 이 아니라 **모름**이고, 모르면 현재를 단정하지 않는다.
 */
export interface StandingsSnapshot {
  rows: StandingsRow[];
  fetchedAt?: string;
  /**
   * 이 순위표가 **어느 시즌의 것인가** (삼순 2026-08-28 4차 NO-GO ②).
   *
   * 🔴 upstream URL 이 `seasons/2026` 고정이라, 해가 바뀌어도 2026 최종 순위가 계속 온다.
   *   시즌 표기를 버리면 소비자는 그걸 `2027 진행 중` 으로 말한다 — 값은 작년 것인데.
   *   **부재는 0 이 아니라 모름**이므로 optional 이고, 모르면 현재를 단정하지 않는다.
   */
  season?: number;
}

/** Preserve each answered metric's own response metadata; never substitute the local clock. */
export function composeTeamRecordProvenance(
  metrics: readonly TeamMetricKey[],
  standings: StandingsSnapshot,
  records: TeamRecordsPayload,
): string {
  const sources = new Set(metrics.map((metric) => TEAM_METRICS[metric].source === "standings" ? "standings" : "records"));
  const lines = [...sources].map((source) => {
    const snapshot = source === "standings" ? standings : records;
    const label = source === "standings" ? "앱 순위표" : "앱 팀기록";
    const season = Number.isInteger(snapshot.season) && snapshot.season! >= 1900 && snapshot.season! <= 9999
      ? `${snapshot.season} 시즌` : "시즌 미확인";
    const ms = snapshot.fetchedAt ? Date.parse(snapshot.fetchedAt) : NaN;
    const time = Number.isFinite(ms)
      ? new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).format(new Date(ms)) + " KST"
      : "미확인";
    return `${label} · ${season} · 응답 시각 ${time}입니다.`;
  });
  return lines.length ? `\n\n${lines.join("\n")}\n실제 수집·경기 반영 완료 시각을 뜻하지는 않습니다.` : "";
}

export interface TeamRecordFetchers {
  fetchStandings: () => Promise<StandingsSnapshot>;
  fetchTeamRecords: () => Promise<TeamRecordsPayload>;
}

/**
 * production 주입값을 만드는 seam.
 *
 * 서버가 인라인 lambda 로 넣으면 게이트가 "호출문 존재"만 보는 정규식으로 전락한다
 * (`createServedRecordFetcher` 와 같은 이유 — 삼순 3차 P0-3).
 */
export function createTeamRecordFetchers(): TeamRecordFetchers {
  return {
    fetchStandings: async () => {
      const payload = await getJson<{
        standings?: StandingsRow[]; fetchedAt?: string; season?: number;
      }>("/api/standings");
      if (!Array.isArray(payload.standings)) throw new Error("standings payload has no standings array");
      // fetchedAt·season 은 **응답 본문**에서 가져온다 — 여기서 `Date.now()` 를 찍거나
      // 시즌을 버리면 CDN 캐시에서 온 15분 전 값이 방금 값이 되고(삼순 P0-③),
      // 작년 최종 순위가 올해 현황으로 둔갑한다(삼순 4차 ②).
      return { rows: payload.standings, fetchedAt: payload.fetchedAt, season: payload.season };
    },
    fetchTeamRecords: () => getJson<TeamRecordsPayload>("/api/team-records"),
  };
}

export type TeamRecordOutcome =
  | { kind: "ok"; team: string; label: string; value: string }
  /** 조회는 됐는데 그 팀 행이 없다 — 추정하지 않는다. */
  | { kind: "missing" };

function formatRate(value: unknown, digits: number): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return "";
  return num.toFixed(digits);
}

/**
 * 팀 지표 1건을 **원값 그대로** 문자열로 만든다.
 *
 * ⚠️ 계산하지 않는다. 승률을 wins/games 로 다시 구하거나 게임차를 유도하지 않는다 —
 * 앱이 보여주는 값과 1비트라도 달라지면 이 기능의 유일한 계약이 깨진다.
 */
export function resolveTeamRecord(
  metric: TeamMetricKey,
  canonicalTeam: string,
  standings: StandingsRow[],
  records: TeamRecordsPayload,
  teamIdOf: (canonical: string) => number | null,
): TeamRecordOutcome {
  const teamId = teamIdOf(canonicalTeam);
  if (teamId === null) return { kind: "missing" };
  const def = TEAM_METRICS[metric];
  const label = def.label;

  if (def.source === "standings") {
    const row = standings.find((entry) => entry.teamId === teamId);
    if (!row) return { kind: "missing" };
    if (metric === "record") {
      const draws = Number(row.draws) || 0;
      const value = draws > 0
        ? `${row.wins}승 ${row.losses}패 ${draws}무`
        : `${row.wins}승 ${row.losses}패`;
      return { kind: "ok", team: canonicalTeam, label, value };
    }
    if (metric === "ranking") {
      if (!Number.isFinite(Number(row.ranking))) return { kind: "missing" };
      return { kind: "ok", team: canonicalTeam, label, value: `${row.ranking}위` };
    }
    if (metric === "winRate") {
      const rate = formatRate(row.winRate, 3);
      return rate ? { kind: "ok", team: canonicalTeam, label, value: rate } : { kind: "missing" };
    }
    if (metric === "gamesBehind") {
      const gb = Number(row.gamesBehind);
      if (!Number.isFinite(gb)) return { kind: "missing" };
      return { kind: "ok", team: canonicalTeam, label, value: gb === 0 ? "0.0 (선두)" : `${gb.toFixed(1)}` };
    }
    const raw = (row as unknown as Record<string, unknown>)[metric];
    if (raw === undefined || raw === null || raw === "" || !Number.isFinite(Number(raw))) return { kind: "missing" };
    return { kind: "ok", team: canonicalTeam, label, value: String(raw) };
  }

  const rows = def.source === "batting" ? records.batting : records.pitching;
  if (!Array.isArray(rows)) return { kind: "missing" };
  const row = rows.find((entry) => Number(entry.teamId) === teamId);
  if (!row) return { kind: "missing" };
  const raw = row[metric];
  if (raw === undefined || raw === null || raw === "") return { kind: "missing" };
  if (def.kind === "rate") {
    // 이미 문자열 표기(".270")로 오면 그대로 쓴다 — 재포맷은 앱 표기와 어긋날 수 있다.
    return { kind: "ok", team: canonicalTeam, label, value: String(raw) };
  }
  if (!Number.isFinite(Number(raw))) return { kind: "missing" };
  return { kind: "ok", team: canonicalTeam, label, value: String(raw) };
}

export const TEAM_RANK_SCOPE_HOLD = "그 조건의 팀 순위는 확인할 자료가 없습니다.";
export const LEAGUE_RANK_NOTICE = " 다른 기록이나 조건의 순위를 물으셨다면 해당 자료는 없습니다.";

export function leagueRankLabel(season?: number): string {
  return `${season && Number.isInteger(season) && season >= 1900 && season <= 9999 ? `${season} ` : ""}KBO 리그 순위`;
}

// An unparsed request ending is not a reason to withhold a valid season rank.
// A different statistic is: never turn e.g. 피홈런 into 홈런 or 도루저지율 into 도루.
export function conflictingTeamMetricRank(
  question: string, metrics: readonly TeamMetricKey[], aliases: readonly string[],
): boolean {
  let words = question.normalize("NFKC").toLowerCase();
  for (const alias of aliases) words = words.replaceAll(alias.toLowerCase(), " ");
  const text = words.replace(/\s+/g, "");
  // Check metric boundaries before removing spaces: 팀홈런 and 만루홈런 are not the same.
  const separated = words.replace(/구단|팀/g, " ");
  for (const { metric, pattern } of TEAM_PATTERNS) {
    if (!metrics.includes(metric) || TEAM_METRICS[metric].source === "standings") continue;
    for (const match of separated.matchAll(new RegExp(pattern.source, pattern.flags + "g"))) {
      const left = separated.slice(0, match.index);
      const right = separated.slice(match.index! + match[0].length);
      if (/[가-힣a-z0-9]$/.test(left) || /^(?:당|률|율|비율|비중|성공|실패|저지|허용)/.test(right)) return true;
    }
  }
  if (/피(?:홈[런란]|안타|타[율률]|출루율|장타율|ops|도루)|득점권|장타성안타|홈런당|도루(?:저지|성공|실패)|허용|삼진율|홈[런란](?:율|비율)|안타율|득점률/.test(text)) return true;
  if (metrics.includes("so") && /(?<!탈)삼진/.test(text)) return true;
  if (metrics.some(m => m !== "ranking" && TEAM_METRICS[m].source === "standings")) return true;
  // A second, separate league rank must not disappear into a single metric rank.
  return !rankedTeamMetrics(question, metrics).length;
}

export const TEAM_SEASON_NOTICE = "특정 기간·상황이나 다른 기록의 순위를 물으셨다면 해당 자료는 없습니다.";

// Unconsumed words determine whether to disclose the scope, not whether to answer.
export function hasClearTeamRankScope(
  question: string,
  metrics: readonly TeamMetricKey[],
  aliases: readonly string[],
  season: number,
): boolean {
  if (!metrics.includes("ranking")) return true;
  const hasStat = metrics.some(m => TEAM_METRICS[m].source !== "standings");
  const hasStanding = metrics.some(m => m !== "ranking" && TEAM_METRICS[m].source === "standings");
  if (hasStanding && (hasStat || !/(?:랑|와|과|하고|및|,|몇\s*[승패])/.test(question))) return false;
  let text = question.normalize("NFKC").toLowerCase();
  // “순위 몇 위야” repeats one rank cue, not two separate requests.
  text = text.replace(/(?:순위|랭킹|등수)\s*(?:는|가)?\s*몇\s*(?:위|등)/g, "순위");
  const rankWords = text.match(new RegExp(TEAM_RANK_PATTERN.source, "g")) ?? [];
  if (rankWords.length > 1 && (rankWords.length > metrics.length - 1 || !rankedTeamMetrics(text, metrics).length)) return false;
  for (const alias of [...aliases].sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(alias.toLowerCase(), " ");
  }
  for (const {metric, pattern} of TEAM_PATTERNS) {
    if (!metrics.includes(metric)) continue;
    // Bare strikeouts may also mean batting strikeouts, unlike 탈삼진.
    const token = metric === "so" ? /탈\s*삼진/ : pattern;
    text = text.replace(new RegExp(token.source, token.flags + "g"), " ");
  }
  // Do not strip single letters inside an unknown word (피홈런 → 피, 장타율 stays intact).
  text = text.replace(new RegExp(`(?<!\\d)${season}(?!\\d)\\s*년?`, "g"), " ")
    .replace(/오늘\s*기준|현재까지|지금까지|이번\s*시즌|올\s*시즌|정규\s*(?:시즌|리그)|올해|현재|지금|시즌|누적|전체|기준|kbo|리그에서|리그|구단|팀/g, " ")
    .replace(/알려\s*(?:주세요|줘요|줘)|궁금(?:합니다|해요|해)|어떻게\s*(?:되나요|돼요|돼)|부탁(?:해요|해|합니다)/g, " ");
  return text.split(/[\s,.?!~·]+/u).every(word =>
    /^(?:이야|야|임|에요|인가요|인가|입니까|인지|이니|니|이에요|예요|요|은|는|가|이|을|를|의|와|과|이?랑|하고|및|수|좀|도|으로|로)?$/.test(word));
}

// /api/team-records: 30 min in memory + CDN 10 min fresh + 20 min stale-while-revalidate.
const TEAM_RANK_MAX_AGE_MS = 60 * 60 * 1000;

/** Keep an explicitly separate request like “LG 순위와 홈런 수” on the multi-value path. */
export function rankedTeamMetrics(question: string, metrics: readonly TeamMetricKey[]): TeamMetricKey[] {
  if (!metrics.includes("ranking")) return [];
  const text = question.normalize("NFKC").toLowerCase();
  const ranked = metrics.filter((metric) => TEAM_METRICS[metric].source !== "standings");
  const first = text.match(/순위\s*(?:와|랑|하고|,|및)/);
  if (first && !TEAM_PATTERNS.some(({ metric, pattern }) =>
    ranked.includes(metric) && pattern.test(text.slice(0, first.index)))) return [];
  const position = (key: TeamMetricKey) => text.search(TEAM_PATTERNS.find(({ metric }) => metric === key)!.pattern);
  return ranked.sort((a, b) => position(a) - position(b));
}

/** Rank the displayed values, not the league standings or an inferred unrounded rate. */
export function resolveTeamMetricRank(
  metric: TeamMetricKey,
  team: string,
  records: TeamRecordsPayload,
  clubs: readonly { canonical: string; teamId: number }[],
  now: number,
): TeamRecordOutcome {
  const missing = { kind: "missing" } as const;
  const def = TEAM_METRICS[metric];
  const age = now - Date.parse(records.fetchedAt ?? "");
  if (def.source === "standings" || records.season !== kstSeasonOf(now)
    || !Number.isFinite(age) || age < 0 || age > TEAM_RANK_MAX_AGE_MS) return missing;
  const rows = records[def.source];
  const remaining = new Set(clubs.map((c) => c.teamId));
  const id = clubs.find((c) => c.canonical === team)?.teamId;
  if (!id || remaining.size !== 10 || !Array.isArray(rows) || rows.length !== 10) return missing;

  const values: number[] = [];
  let target: string | undefined;
  for (const row of rows) {
    if (!row || !remaining.delete(row.teamId)) return missing;
    const raw = row[metric];
    if (typeof raw !== "string" && typeof raw !== "number") return missing;
    const text = String(raw);
    if (!/^(?:\d+|\d*\.\d+)$/.test(text)) return missing;
    const value = Number(text);
    if (!Number.isFinite(value) || (def.kind === "count" && !Number.isSafeInteger(value))
      || (metric === "avg" && value > 1) || (metric === "ops" && value > 5)) return missing;
    values.push(value);
    if (row.teamId === id) target = text;
  }
  if (target === undefined) return missing;
  const lower = metric === "era" || metric === "whip";
  const score = Number(target);
  const rank = 1 + values.filter((v) => lower ? v < score : v > score).length;
  const tie = values.filter((v) => v === score).length > 1 ? "공동 " : "";
  const unit = metric === "runs" ? "점" : def.kind === "count" ? "개" : "";
  return { kind: "ok", team, label: def.label, value: `10개 구단 중 ${tie}${rank}위(${target}${unit})` };
}

/** 받침 유무로 은/는 를 가른다. `순위은` 같은 문장이 그대로 유저에게 간다. */
function hasFinalConsonant(word: string): boolean {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return false;
  return (code - 0xac00) % 28 !== 0;
}

export function composeTeamRecordAnswer(outcome: Extract<TeamRecordOutcome, { kind: "ok" }>): string {
  const topicParticle = hasFinalConsonant(outcome.label) ? "은" : "는";
  return `${outcome.team} ${outcome.label}${topicParticle} ${outcome.value}입니다.`;
}

// ── 현재 구단 상황 블록 (tier L — 2026-08-28 답변 품질 실측 반영) ──────────────────
//
// 🔴 왜 필요한가 (48시간 원장 645건 judge 전수 실측):
//   `team_rag` 38건 중 GOOD 이 11건(29%)뿐이었다. 나머지는 STALE·WRONG 이고 전부 같은
//   모양이다 — **나무위키 스냅샷에는 시점이 없어서** 모델이 과거 서술을 현재로 단정한다.
//     · `롯데 가을야구 갈 수 있을까?` → "이미 진출이 좌절되었어요" (시즌 진행 중인데 과거완료)
//     · `한화 감독 누구여` → 역대 감독 나열 (현 감독 없음)
//     · `롯데 투수 선발진` → 과거 시즌 로테이션
//
//   근본 원인은 프롬프트 문구가 아니라 **입력에 현재가 없다**는 것이다. 같은 코드베이스의
//   뉴스클리핑·프리뷰·경기요약은 이미 `standings-guard` 로 공식 순위표를 주입하는데
//   야잘알봇 파이프라인만 안 하고 있었다(2026-08-28 배선 실측).
//
// ⚠️ 이 블록은 **숫자 계약을 열지 않는다.** tier2 출력의 숫자 전면 HOLD 는 그대로다
//   (`validateRagResponse` 미변경). 블록의 역할은 모델이 *현재를 알고 서술하게* 하는 것이지
//   수치를 옮겨 적게 하는 것이 아니다. "근거에 있다 ≠ 근거가 그렇게 진술했다"(2026-08-07
//   4라운드 결론)는 정본 블록에도 똑같이 적용된다 — 블록에 `3위`·`55승` 이 있다고
//   `3승` 조합이 막히지 않는다. 그래서 숫자는 계속 코드가 기계적으로 버린다.
//
// 계약:
//   · 값은 `resolveTeamRecord` 와 **같은 원값**을 쓴다(재계산·재포맷 금지, 앱 순위표와 동일).
//   · 한 지표라도 못 읽으면 그 줄을 빼고, 순위 줄조차 못 만들면 **블록 자체를 만들지 않는다**
//     (`null`) — 반쪽 블록으로 "현재"를 주장하게 하는 것이 안 주는 것보다 나쁘다.
//   · 조회 실패는 호출부가 처리한다. 이 함수는 순수 함수다(게이트가 직접 태울 수 있어야 한다).

/**
 * 질문이 요구하는 **현재성 종류**(claim scope). 삼순 2026-08-28 착수 조건 ③ —
 * 순위·로스터·상대전적을 **모든 team_rag 프롬프트에 통째로 넣지 않는다**.
 *
 * 🔴 왜 범위를 가르는가: 무관한 정본을 넣으면 모델이 그걸 답에 끌어다 쓴다.
 *   `한화 응원가 알려줘` 에 순위표를 주면 응원가 서술에 성적 이야기가 섞인다.
 *   그리고 범위 밖 주제(감독·등번호·선발로테이션)는 **우리가 정본을 안 가졌으므로**
 *   블록이 없는 것이 맞다 — 그때는 프롬프트의 "현재 확인 불가 + 역사 맥락 명시" 계약이 받는다.
 */
export type LiveTeamScope = "standing" | "batting" | "pitching" | "none";

/** scope 별 주입 지표 — 닫힌 집합. 여기 없는 지표는 블록에 들어가지 않는다. */
const LIVE_SCOPE_METRICS: Record<Exclude<LiveTeamScope, "none">, readonly TeamMetricKey[]> = {
  standing: ["ranking", "record", "winRate", "gamesBehind", "games"],
  batting: ["ranking", "avg", "ops", "hr", "runs"],
  pitching: ["ranking", "era", "whip", "so", "sv"],
};

/**
 * 질문 → 필요한 현재성 scope.
 *
 * ⚠️ 이 판정은 **닫힌 집합**이라 룰이 맞다(M90 기준: 입력이 지표어 폐쇄집합).
 *   의도를 분류하는 게 아니라 **어떤 정본을 같이 줄까**를 고를 뿐이고,
 *   잘못 골라도 안전하다(과탐=무관한 정본 1줄, 미탐=종전 계약인 "현재 확인 불가").
 *   반면 자유 서술을 뜼어보는 것은 LLM 의 몫이다 — 여기서 하지 않는다.
 */
export function resolveLiveTeamScope(question: string): LiveTeamScope {
  const normalized = question.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  // 투구·마운드 축이 먼저 — `선발진 방어율` 같은 복합어에서 타격으로 밀리면 안 된다.
  if (/투수|마운드|불펜|방어율|평균자책|era|whip|탈삼진|세이브|실점/.test(normalized)) return "pitching";
  if (/타격|타선|타율|홈런|득점|출루|장타|ops|도루|타당/.test(normalized)) return "batting";
  if (
    /순위|몇\s*위|등수|랭킹|게임\s*차|승차|성적|전적|승률|가을야구|포스트시즌|진출|떨어질|탈락|우승\s*가능|요즘\s*어때|요증\s*어때|잘하|못하|부진|상승세|연승|연패/
      .test(normalized)
  ) return "standing";
  return "none";
}

/**
 * tier L 근거의 **provenance envelope** (삼순 2026-08-28 착수 조건 ②).
 *
 * 🔴 "tier L = 항상 최신" 은 틀렸다. `/api/team-records` 는 기본 시즌이 **고정 2026**이고
 *   장애 시 **만료된 메모리 캐시**를 그대로 돌려준다(route 실측). 즉 응답 200 은
 *   신선도의 증거가 아니다 — M90 `값으로는 결측을 판정할 수 없다` 와 같은 축이라
 *   provenance 를 **값과 별도 축**으로 싫고 실패 시 현재 단정을 금지한다.
 */
export interface LiveTeamProvenance {
  /**
   * 이 값을 **upstream 에서 받은** 시각(ms).
   *
   * 🔴 우리가 응답을 받은 시각이 아니다 (삼순 2026-08-28 P0-③). `/api/team-records` 는
   *   upstream 장애 시 만료 캐시를 200 으로 돌려주므로, 수신 시각을 쓰면 몇 시간 묵은
   *   값이 방금 값이 된다. 소스가 실어보낸 `fetchedAt` 을 결속해야 TTL 이 의미를 갖는다.
   *   소스가 안 실어보내면 **모름**이고, 모르면 현재를 단정하지 않는다.
   */
  fetchedAt: number;
  /** 판정 기준 시각(ms). */
  now: number;
  /** 허용 최대 나이(ms). 초과는 "현재"를 말할 근거 상실로 보고 fail-close. */
  maxAgeMs: number;
  /** 기대 시즌(KST 연도). `records.season` 과 불일치면 fail-close. */
  expectedSeason: number;
  /**
   * 순위표가 실어보낸 시즌 (삼순 2026-08-28 4차 NO-GO ②).
   *
   * 🔴 종전에는 standing scope 만 시즌 검사를 **건너뛰었다** — `/api/standings` 가 시즌을
   *   안 실어보냈기 때문인데, 그 결과 `2027 정규시즌 진행 중` 이라 적으면서 2026 최종
   *   순위를 보여주는 반례가 열려 있었다. 이제 API 가 실어보내므로 전 scope 에서 검사한다.
   *
   * ⚠️ **부재는 0 이 아니라 모름**이다. 없으면 현재를 단정하지 않는다(fail-close).
   */
  standingsSeason?: number;
}

/**
 * tier L 블록 상한 — upstream 캐시(team-records 30분 + SWR)보다 넓게 잡으면 의미가 없고,
 * 좁게 잡으면 정상 응답을 계속 버린다. 상수로 박고 env 로 느슨하지 않는다(M90).
 */
export const LIVE_TEAM_BLOCK_MAX_AGE_MS = 45 * 60 * 1000;

/** 정규시즌 총 경기 수 (KBO 2026 = 팀당 144). 잔여 경기 산출의 유일한 근거. */
export const KBO_REGULAR_SEASON_GAMES = 144;

/** KST 기준 연도 — 시즌 결속 판정의 SSOT. */
export function kstSeasonOf(nowMs: number): number {
  return Number(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric",
  }).format(new Date(nowMs)));
}

/** 블록 생성 실패 사유 — 게이트가 어느 축이 닫혔는지 구분해 고정한다. */
export type LiveTeamBlockOutcome =
  | { kind: "ok"; block: string }
  | { kind: "skip"; reason: "scope_none" | "stale" | "season_mismatch" | "no_ranking" | "no_metrics" };

/**
 * 구단의 **현재 시즌 상황** 블록을 만든다 (tier L).
 *
 * 반환 문자열은 프롬프트에 데이터 구획으로 들어간다. 지시문은 넣지 않는다 —
 * 지시는 systemInstruction 에만 둔다(프롬프트 인젝션 경계 계약).
 *
 * fail-close 축 4개 — 하나라도 걸리면 블록을 만들지 않는다:
 *   · `scope_none`     질문이 이 정본을 안 요구함(감독·응원가·등번호…)
 *   · `stale`          관측 시각이 TTL 밖 → 현재 단정 금지
 *   · `season_mismatch` 응답 시즌 ≠ 현재 시즌 → 작년 값을 오늘로 말하지 않는다
 *   · `no_ranking`     순위를 못 읽음 → 반쪽 블록으로 "현재"를 주장하게 두지 않는다
 */
export function buildLiveTeamBlock(
  canonicalTeam: string,
  standings: StandingsRow[],
  records: TeamRecordsPayload,
  teamIdOf: (canonical: string) => number | null,
  scope: LiveTeamScope,
  provenance: LiveTeamProvenance,
): LiveTeamBlockOutcome {
  if (scope === "none") return { kind: "skip", reason: "scope_none" };

  // ① 신선도 — 응답 200 은 신선하다는 뜻이 아니다(upstream 만료 캐시 fail-soft).
  const ageMs = provenance.now - provenance.fetchedAt;
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > provenance.maxAgeMs) {
    return { kind: "skip", reason: "stale" };
  }
  // ② 시즌 결속 — **전 scope** 에서 강제한다 (삼순 2026-08-28 4차 NO-GO ②).
  //
  //    🔴 종전에는 `scope !== "standing"` 으로 순위 질문만 검사를 건너뛰었다. 이유는
  //      "standings 에 season 필드가 없어서" 였는데, 그건 소스의 한계가 아니라 **우리가
  //      안 실어보낸 것**이었다. 그 결과 해가 바뀌면 2026 최종 순위를 `2027 진행 중` 으로
  //      말하는 반례가 그대로 열려 있었다. 검사를 건너뛰는 예외가 곧 구멍이었다.
  //
  //    ⚠️ 부재(`undefined`)는 0 이 아니라 **모름**이다 — 모르면 현재를 단정하지 않는다.
  //      값으로는 결측을 판정할 수 없으므로 provenance 를 별도 축으로 본다(M90).
  const usesRecords = scope !== "standing";
  if (usesRecords && records.season !== provenance.expectedSeason) {
    return { kind: "skip", reason: "season_mismatch" };
  }
  // 순위표는 모든 scope 가 쓴다(ranking 지표가 전 scope 에 들어 있다).
  if (provenance.standingsSeason !== provenance.expectedSeason) {
    return { kind: "skip", reason: "season_mismatch" };
  }

  const lines: string[] = [];
  for (const metric of LIVE_SCOPE_METRICS[scope]) {
    const outcome = resolveTeamRecord(metric, canonicalTeam, standings, records, teamIdOf);
    if (outcome.kind !== "ok") continue;
    lines.push(`${outcome.label}: ${outcome.value}`);
  }
  // 순위를 못 읽으면 "현재"를 말할 근거가 없다.
  const rankOutcome = resolveTeamRecord("ranking", canonicalTeam, standings, records, teamIdOf);
  if (rankOutcome.kind !== "ok") return { kind: "skip", reason: "no_ranking" };
  if (lines.length === 0) return { kind: "skip", reason: "no_metrics" };

  // 잔여 경기 — 삼순 착수 조건 ③: `가을야구 확률` 은 확률 모델이 없으므로
  // 순위·게임차·잔여경기까지만 답해야 한다. 그 세 번째 값을 공급한다.
  if (scope === "standing") {
    const row = standings.find((entry) => entry.teamId === teamIdOf(canonicalTeam));
    const played = Number(row?.games);
    if (Number.isFinite(played) && played >= 0 && played <= KBO_REGULAR_SEASON_GAMES) {
      lines.push(`잔여 경기: ${KBO_REGULAR_SEASON_GAMES - played}`);
    }
  }

  const observedKst = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(provenance.fetchedAt));
  // 🔴 `정규시즌 진행 중` 을 쓰지 않는다 (삼순 2026-08-28 4차 NO-GO ②).
  //   우리는 phase(정규시즌/포스트시즌/종료)를 **어디서도 관측하지 않는다**. 관측하지 않은
  //   것을 문장으로 단정하면 그건 값이 아니라 우리가 지어낸 것이다 — 순위표가 최종 순위를
  //   주는 시즌 종료 후에도 "진행 중" 이라고 말하게 된다.
  //   시즌 결속(위 ②)이 보장하는 것은 **"이 값은 그 시즌의 것"** 까지이지 "그 시즌이 지금
  //   진행 중" 이 아니다. 그래서 관측한 것(시즌·관측일·출처)만 적는다.
  return {
    kind: "ok",
    block: [
      `${canonicalTeam} — ${provenance.expectedSeason} 시즌 기준 (관측 ${observedKst}, 출처 KBO 순위표·팀기록)`,
      ...lines,
    ].join("\n"),
  };
}

// ── 복수 구단 구조화 경로 (2026-08-16 삼순 NO-GO 반영) ────────────────────────────
//
// 🔴 종전 종단은 `resolveMentionedTeam()` 이 **구단 정확히 1개**일 때만 통과했다.
//   그런데 운영 로그의 순위·게임차 질문은 전부 2개 구단이다(`엘지랑 두산이랑 몇게임 차야?`).
//   조사·음독 결속을 고쳐 구단이 2개로 잡히게 만들어도, 그 다음 단계에서
//   `canonicalTeam=null → history_hold` 로 끝나 **유저가 받는 답은 그대로였다**.
//
// 그래서 2개 구단 질문을 구조화 조회로 답하는 경로를 연다. 계약은 단일 구단과 동일하다:
//   · 조회한 원값 그대로. 앱 순위표가 보여주는 값과 1비트도 다르면 안 된다.
//   · 한 팀이라도 행이 없으면 **부분 답변을 만들지 않고** 통째로 fail-close 한다.
//   · LLM 미경유.
//
// ⚠️ 3개 이상은 열지 않는다. 열거 대상이 늘수록 "무엇을 묻는지"가 모호해지고
//   (`엘지 두산 기아 중 누가 제일 잘해?` = 순위 나열이 아니라 평가 요구),
//   폐쇄집합을 2로 고정하는 편이 판정이 결정론적이다.

/**
 * 두 구단 pair 경로가 답할 수 있는 지표 — **폐쇄집합** (2026-08-16 삼순 2차 NO-GO).
 *
 * 🔴 1차 구현은 `구단 2개 + 지원 지표 아무거나` 면 전부 시즌 집계 쌍으로 답했다.
 *   실측 오답(삼순 지적 그대로 재현):
 *     `LG와 두산 전적 알려줘`        → 양 팀 **시즌** 전적 (맞대결이 아니다)
 *     `LG가 두산 상대로 몇 승 했어?` → 시즌 승수 `LG 58 / 두산 55`
 *     `엘지랑 두산 팀타율`           → 시즌 팀타율 나열
 *   구단 2개를 나열하는 질문은 대개 **두 팀을 견주는** 질문이고, 시즌 집계 나열은
 *   그 질문에 대한 답이 아니다. 순위·게임차만이 "두 팀을 견주는" 의미가 시즌 집계로
 *   정확히 성립하는 지표다(순위표가 곧 그 비교표다).
 *
 * 그래서 pair 경로를 이 둘로 닫는다. 나머지 지표는 단일 구단 질문으로만 답한다.
 * 확장하려면 그 지표에서 "두 팀 나열"이 질문의 답이 되는지부터 따져야 한다.
 */
export const TEAM_PAIR_METRICS = ["ranking", "gamesBehind"] as const;
export type TeamPairMetric = (typeof TEAM_PAIR_METRICS)[number];

export function isTeamPairMetric(metric: TeamMetricKey): metric is TeamPairMetric {
  return (TEAM_PAIR_METRICS as readonly string[]).includes(metric);
}

/** 두 구단 질문의 결과. 부분 성공은 없다 — 둘 다 있거나, 없거나. */
export type TeamPairOutcome =
  | {
      kind: "ok";
      label: string;
      rows: ReadonlyArray<{ team: string; value: string }>;
      /** `gamesBehind` 일 때만: 두 팀 **사이의** 게임차. 그 외 지표는 undefined. */
      pairGamesBehind?: string;
    }
  | { kind: "missing" };

/**
 * 두 구단의 같은 지표를 각각 조회한다.
 *
 * 단일 구단 경로(`resolveTeamRecord`)를 **그대로 재사용**한다 — 값 산출 로직을 복제하면
 * 두 경로가 갈라져 "한 팀만 물으면 A, 두 팀을 물으면 B" 가 된다.
 *
 * `gamesBehind` 만 추가로 **두 팀 사이의 게임차**를 계산한다. 이것은 유일한 파생값이라
 * 근거를 명시한다: KBO 게임차는 선두 대비 값이므로 두 팀 사이 게임차는 그 차의 절대값이고,
 * 이는 `((Wa-La)-(Wb-Lb))/2` 와 항등이다. 2026-08-16 production standings 45쌍 전수에서
 * 위반 0건으로 확인했다(게이트가 매 실행 재검증한다). 원값을 파싱하지 않고 standings 행에서
 * 직접 읽는다 — 표시 문자열(`0.0 (선두)`)을 되파싱하면 표기가 바뀌는 순간 조용히 깨진다.
 */
export function resolveTeamPairRecord(
  metric: TeamMetricKey,
  teams: readonly [string, string],
  standings: StandingsRow[],
  records: TeamRecordsPayload,
  teamIdOf: (canonical: string) => number | null,
): TeamPairOutcome {
  // 폐쇄집합 밖 지표는 pair 로 답하지 않는다 — 시즌 집계 나열은 견주기 질문의 답이 아니다.
  if (!isTeamPairMetric(metric)) return { kind: "missing" };
  const [teamA, teamB] = teams;
  if (teamA === teamB) return { kind: "missing" };
  const a = resolveTeamRecord(metric, teamA, standings, records, teamIdOf);
  const b = resolveTeamRecord(metric, teamB, standings, records, teamIdOf);
  // 한 팀이라도 없으면 통째로 닫는다. 한 행만 답하면 유저는 다른 팀 값을 못 받은 채
  // "답을 받았다"고 인식한다 — 그게 더 나쁘다.
  if (a.kind !== "ok" || b.kind !== "ok") return { kind: "missing" };

  const rows = [
    { team: a.team, value: a.value },
    { team: b.team, value: b.value },
  ] as const;

  if (metric !== "gamesBehind") return { kind: "ok", label: a.label, rows };

  const idA = teamIdOf(teamA);
  const idB = teamIdOf(teamB);
  if (idA === null || idB === null) return { kind: "missing" };
  const rowA = standings.find((entry) => entry.teamId === idA);
  const rowB = standings.find((entry) => entry.teamId === idB);
  if (!rowA || !rowB) return { kind: "missing" };
  const gbA = Number(rowA.gamesBehind);
  const gbB = Number(rowB.gamesBehind);
  if (!Number.isFinite(gbA) || !Number.isFinite(gbB)) return { kind: "missing" };
  return { kind: "ok", label: a.label, rows, pairGamesBehind: Math.abs(gbA - gbB).toFixed(1) };
}

/**
 * 두 구단 답변 문장. 톤 SSOT(합니다체)를 지킨다.
 *
 * 게임차는 **유저가 물은 것**(두 팀 사이)을 먼저 답하고, 선두 대비 원값을 근거로 덧붙인다.
 * 파생값만 주면 앱 순위표와 대조가 안 되고, 원값만 주면 질문에 답하지 않은 것이다.
 */
export function composeTeamPairAnswer(outcome: Extract<TeamPairOutcome, { kind: "ok" }>): string {
  const [a, b] = outcome.rows;
  const listed = `${a.team} ${outcome.label}${hasFinalConsonant(outcome.label) ? "은" : "는"} ${a.value}, `
    + `${b.team}${hasFinalConsonant(b.team) ? "은" : "는"} ${b.value}입니다.`;
  if (outcome.pairGamesBehind === undefined) return listed;
  // ⚠️ `삼성와` 처럼 받침을 무시한 조사가 그대로 유저에게 간다 — 공동격도 갈라준다.
  //   구단명은 한글(`삼성`)·알파벳(`KT`) 이 섞여 있어 `hasFinalConsonant` 가 알파벳에
  //   false 를 주는데, 그 경우 `와` 가 맞다(`KT와`). 한글 받침만 `과` 로 간다.
  return `${a.team}${hasFinalConsonant(a.team) ? "과" : "와"} ${b.team}의 게임차는 `
    + `${outcome.pairGamesBehind}게임입니다.\n`
    + `선두 대비 게임차는 ${a.team} ${a.value}, ${b.team} ${b.value}입니다.`;
}
