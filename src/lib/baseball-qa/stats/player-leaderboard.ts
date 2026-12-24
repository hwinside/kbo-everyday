import { rankByStat } from "../../stats/title-rankings";
import { readRankPlayerId } from "./rank-request-context";
import { recordPlayerNamesMatch } from "./record-player-identity";
import { STATS_STALE_MS, SUPPORTED_SEASON } from "./season-record";
import { kstSeasonOf } from "./team-record";
import type { ServedBatterSnapshot } from "./served-record";
import { OPERATION_DATA_ANSWER, unsupportedOperationScope } from "./question-operation";

const metrics = {
  홈런: "hr",
  안타: "hits",
  타점: "rbi",
  도루: "sb",
  타율: "avg",
  탈삼진: "so",
  삼진: "so",
  세이브: "saves",
  다승: "wins",
  평균자책점: "era",
  era: "era",
} as const;
type Team = { canonical: string; shorts: readonly string[]; nicks: readonly string[] };
type Player = { name: string; entityId: string };
type Fetch = (table: "pitcher" | "batter") => Promise<ServedBatterSnapshot>;

// Only a complete individual request owns the rank. Never strip unknown qualifiers.
export async function individualRank(
  question: string,
  now: number,
  teams: readonly Team[],
  player: Player | null | undefined,
  fetch: Fetch,
) {
  if (unsupportedOperationScope(question)) return null;
  let q = question
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/[?!.~]+$/u, "");
  if (/팀|구단|예측|예상|통산|역대|내년|작년|최다승률/.test(q)) return null;
  q = q.replace(/^(?:현재|올해|이번시즌|올시즌|2026년?(?:시즌)?)?(?:kbo|리그전체|전체리그)?/u, "");
  let club: string | undefined;
  for (const t of teams) {
    const prefix = [...t.shorts.flatMap((s) => t.nicks.map((n) => s + n)), ...t.shorts, ...t.nicks].find(
      (s) => q.startsWith(s),
    );
    if (prefix) {
      club = t.canonical;
      q = q.slice(prefix.length).replace(/^(?:에서|내|의)/, "");
      break;
    }
  }
  if (player) {
    if (!q.startsWith(player.name.toLowerCase()) || club) return null;
    q = q.slice(player.name.length).replace(/^(?:선수)?(?:의|은|는)?/, "");
  }
  const role = /^(타자|투수|선수|개인)(?:들)?(?:의|중)?/.exec(q);
  if (role) q = q.slice(role[0].length);
  const label = (Object.keys(metrics) as (keyof typeof metrics)[]).find((m) => q.startsWith(m));
  if (label) q = q.slice(label.length);
  const req =
    /^(?:(?:순위|랭킹)(?:는|가)?)?(?:(?:상위|탑|top)([1-9]\d?)명?|([1-9]\d?)(?:위|등)|몇(?:위|등))?(?:선수|타자|투수)?(?:는|가)?(?:누구야|누구인가요|누구|알려줘|알려주세요|보여줘|야|이야|인가요)?$/u.exec(
      q,
    );
  if (!req || !/순위|랭킹|상위|탑|top|[0-9몇](?:위|등)/.test(q)) return null;
  const clarify = (answer: string) => ({ source: "unsure" as const, answer });
  if (!label) return role ? clarify("어떤 지표의 개인 순위를 볼까요? 예: 홈런, 타율, 탈삼진.") : null;
  if (club && !role && !/선수|타자|투수/.test(q)) return null;
  if ((player && (req[1] || req[2])) || (!player && q.includes("몇"))) return null;
  const key = metrics[label];
  const hitter = role?.[1] === "타자" || q.includes("타자");
  const pitcher = role?.[1] === "투수" || q.includes("투수");
  if (label === "삼진" && !pitcher && !hitter)
    return clarify("타자의 삼진 순위와 투수의 탈삼진 순위 중 어느 쪽인가요?");
  const pitching = ["wins", "saves", "era", "so"].includes(key) && !(label === "삼진" && hitter);
  if (pitching ? hitter : pitcher) return null;
  // Keep existing AVG follow-up context and its established rendering.
  if (key === "avg" && !req[1] && !req[2]) return null;
  const n = Number(req[1] ?? req[2] ?? 5);
  if (req[1] && n > 10) return clarify("상위 목록은 한 번에 10명까지 요청해 주세요.");
  const hold = clarify(OPERATION_DATA_ANSWER);
  try {
    const { rows, updatedAt } = await fetch(pitching ? "pitcher" : "batter");
    const at = Date.parse(updatedAt);
    if (
      !Number.isFinite(now) ||
      !Number.isFinite(at) ||
      at > now ||
      now - at > STATS_STALE_MS ||
      kstSeasonOf(now) !== SUPPORTED_SEASON ||
      kstSeasonOf(at) !== SUPPORTED_SEASON
    )
      return hold;
    const ids = new Set<string>();
    const rate = key === "avg" || key === "era";
    const qualified = key === "avg" ? "규정타석" : key === "era" ? "규정이닝" : pitching ? "5경기" : "10경기";
    const eligible = [];
    for (const row of rows) {
      const id = readRankPlayerId(row.kbo_id);
      if (
        !id ||
        ids.has(id) ||
        readRankPlayerId(row.player_key) !== id ||
        !row.name ||
        /[<>\r\n]/.test(row.name) ||
        !teams.some((t) => t.canonical === row.team)
      )
        return hold;
      ids.add(id);
      if (club && row.team !== club) continue;
      if (rate && ![0, 1, "0", "1"].includes(row.qualifiedRate as number)) return hold;
      if (rate && Number(row.qualifiedRate) === 0) continue;
      const raw = row[key];
      if (typeof raw !== "number" && typeof raw !== "string") return hold;
      if (rate ? !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(String(raw)) : !Number.isSafeInteger(raw)) return hold;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || (key === "avg" && value > 1)) return hold;
      if (!rate && (!Number.isSafeInteger(row.games) || Number(row.games) < 0)) return hold;
      eligible.push({ ...row, id, value });
    }
    const statKey = key === "so" ? (pitching ? "so_pitcher" : "so_batter") : key;
    const pool = rankByStat(eligible, statKey) as ((typeof eligible)[number] & { rank: number })[];
    const ties = new Map<number, number>();
    for (const r of pool) ties.set(r.rank, (ties.get(r.rank) ?? 0) + 1);
    if (!pool.length) return hold;
    const stamp = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(at);
    const prefix = `${SUPPORTED_SEASON}시즌 ${stamp} 기준 ${club ?? "KBO"} ${pitching ? "투수" : "타자"} ${label === "era" ? "평균자책점" : label}${qualified ? ` (${qualified} 충족)` : ""}`;
    const ok = (answer: string) => ({ source: "kbo_structured" as const, answer });
    const describe = (r: (typeof pool)[number]) => `${ties.get(r.rank)! > 1 ? "공동 " : ""}${r.rank}위`;
    const score = (v: number) =>
      rate
        ? v.toFixed(key === "avg" ? 3 : 2)
        : `${v}${key === "wins" ? "승" : key === "rbi" ? "타점" : key === "saves" ? "세이브" : "개"}`;
    if (player) {
      const row = rows.find((r) => r.kbo_id === player.entityId);
      if (!row || !recordPlayerNamesMatch(player.entityId, row.name, player.name)) return hold;
      const r = pool.find((r) => r.id === player.entityId);
      if (!r) return qualified ? ok(`${prefix}: ${player.name} 선수는 ${qualified} 미달입니다.`) : hold;
      return ok(`${prefix}: ${r.name}(${r.team}) ${describe(r)}, ${score(r.value)}.`);
    }
    const selected = pool.filter((r) => (req[2] ? r.rank === n : r.rank <= n));
    if (!selected.length) return n <= pool.length ? ok(`${prefix}: 공동 순위로 ${n}위는 없습니다.`) : hold;
    if (selected.length > 20) return clarify("공동 순위가 많습니다. 구단이나 선수를 지정해 주세요.");
    return ok(
      `${prefix}: ${selected.map((r) => `${describe(r)} ${r.name}(${r.team}) ${score(r.value)}`).join(", ")}.`,
    );
  } catch {
    return hold;
  }
}
