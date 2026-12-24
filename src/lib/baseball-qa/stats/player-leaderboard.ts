import { FULL_ENTRY_PITCHER_IDS } from "../../stats/full-entry-roster";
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
  승리: "wins",
  승: "wins",
  평자책: "era",
  평균자책점: "era",
  평균자책: "era",
  방어율: "era",
  era: "era",
} as const;
type Team = { canonical: string; shorts: readonly string[]; nicks: readonly string[] };
type Player = { name: string; entityId: string };
type Fetch = (table: "pitcher" | "batter") => Promise<ServedBatterSnapshot>;

type Metric = keyof typeof metrics;
function parseSlots(text: string, teams: readonly Team[], player?: Player | null) {
  let rest = text;
  let superlative = false,
    direction: string | undefined;
  let count: number | undefined;
  let allowParticle = false;
  let club: string | undefined, role: string | undefined, label: Metric | undefined;
  let rank: string | undefined,
    n = 5,
    generic = false,
    named = false,
    season = false,
    league = false;
  const aliases = teams
    .flatMap((t) =>
      [
        ...t.shorts.flatMap((s) => t.nicks.map((nick) => s + nick)),
        ...t.shorts,
        ...t.nicks,
        ...(t.canonical === "SSG" ? ["쓱"] : []),
      ].map((name) => ({
        name: name.toLowerCase(),
        team: t.canonical,
      })),
    )
    .filter((a) => a.name)
    .sort((a, b) => b.name.length - a.name.length);
  // Consume one typed slot at a time. Never drop unknown conditions or a second operand.
  while (rest) {
    const time = /^((?:현재|지금|올해|이번시즌|올시즌)(?:시점)?|현시점|2026년?(?:시즌)?)/.exec(rest);
    const scope = /^(?:kbo(?:리그)?|리그전체|전체리그|리그)(?:에서|내)?/.exec(rest);
    const team = aliases.find((a) => rest.startsWith(a.name));
    const subject = /^(타자|투수|선수|개인)(?:들)?(?:중에서|중에|중)?/.exec(rest);
    const metric = (Object.keys(metrics) as Metric[]).find((m) => rest.startsWith(m));
    const range = /^1위(?:부터([1-9]\d?)위까지|[~∼〜]([1-9]\d?)위(?:까지)?)/.exec(rest);
    const size = /^([1-9]\d?)명/.exec(rest);
    const degree = /^(?:제일|가장|젤)/.exec(rest);
    const comparison = /^(?:많이(?:친|한|기록한|잡은)|많은|높은|낮은)/.exec(rest);
    const order =
      /^(순위|랭킹|(?:상위|탑|톱|top)([1-9]\d?)명?|([1-9]\d?)(?:위|등)|몇(?:위|등)|왕|선두|넘버원|일등|최다)/.exec(
        rest,
      );
    // These tokens never supply a metric, condition or rank. Unknown modifiers still stop parsing.
    const filler =
      /^(?:알려주세요|알려줘요?|알려주라|보여주세요|보여줘요?|궁금해요?|누군지|누구(?:였어|인가요|예요|야|지|임|죠)?|어떻게(?:돼요|돼|되나요)|이름|사람|뭐(?:야|예요)|인지|인가요|이야|좀|야)/.exec(
        rest,
      );
    if (time && !season) {
      season = true;
      rest = rest.slice(time[0].length);
    } else if (scope && !league) {
      league = true;
      rest = rest.slice(scope[0].length);
    } else if (player?.name && !named && rest.startsWith(player.name.toLowerCase())) {
      named = true;
      rest = rest.slice(player.name.length);
    } else if (team && !club) {
      club = team.team;
      rest = rest.slice(team.name.length).replace(/^(?:에서|내)/, "");
    } else if (subject && !role) {
      role = subject[1];
      rest = rest.slice(subject[0].length);
    } else if (metric && !label) {
      label = metric;
      rest = rest.slice(metric.length);
    } else if (degree && !superlative) {
      superlative = true;
      rest = rest.slice(degree[0].length);
    } else if (comparison && !direction) {
      direction = comparison[0];
      rest = rest.slice(direction.length);
    } else if (size && !count) {
      count = Number(size[1]);
      rest = rest.slice(size[0].length);
    } else if (range && !rank) {
      rank = "top";
      n = Number(range[1] ?? range[2]);
      rest = rest.slice(range[0].length);
    } else if (order) {
      const [, word, top, ordinal] = order;
      if (word === "순위" || word === "랭킹") {
        if (generic) return null;
        generic = true;
      } else {
        if (rank) return null;
        rank = top ? "top" : ordinal ? "nth" : word;
        n = Number(top ?? ordinal ?? 1);
      }
      rest = rest.slice(word.length);
    } else if (filler) {
      rest = rest.slice(filler[0].length);
    } else if (rank && /^인(?:선수|사람|타자|투수)/.test(rest)) {
      rest = rest.slice(1);
    } else if (allowParticle && /^[의이가은는을를]/u.test(rest)) {
      // Only consume a particle after trying every slot (가장, 이글스, etc.).
      rest = rest.slice(1);
      allowParticle = false;
      continue;
    } else return null;
    allowParticle = true;
  }
  if (superlative !== !!direction) return null;
  if (direction) {
    if (rank || !label) return null;
    const key = metrics[label];
    if (
      direction === "낮은"
        ? key !== "era"
        : direction === "높은"
          ? key !== "avg"
          : ["avg", "era"].includes(key)
    )
      return null;
    if (direction.endsWith("친") && key !== "hr" && key !== "hits") return null;
    if (direction.endsWith("잡은") && label !== "탈삼진") return null;
    rank = "leader";
    n = 1;
  }
  if (rank === "왕" && !["홈런", "도루", "타점", "안타", "다승", "세이브", "탈삼진"].includes(label ?? ""))
    return null;
  if (rank === "최다" && (!label || ["era", "avg"].includes(metrics[label]))) return null;
  if (count) {
    if (rank && !["왕", "최다", "leader"].includes(rank)) return null;
    rank = "top";
    n = count;
  } else if (rank === "왕" && generic) {
    rank = "top";
    n = 5;
  }
  if (named !== !!player || (club && (named || league)) || (!generic && !rank)) return null;
  if (named ? rank && !rank.startsWith("몇") : rank?.startsWith("몇")) return null;
  return {
    club,
    role,
    label,
    n,
    top: rank === "top",
    nth: !!rank && !rank.startsWith("몇") && rank !== "top",
  };
}

// Scope is independent of the slot vocabulary. Team standings and unsupported time windows never enter.
export function isIndividualRankScope(question: string) {
  const compact = question.normalize("NFKC").replace(/\s+/gu, "");
  return (
    !/팀|구단|예측|예상|통산|역대|내년|작년|최다승률/.test(compact) && !unsupportedOperationScope(question)
  );
}

// Only a complete individual request owns the rank. Never strip unknown qualifiers.
export async function individualRank(
  question: string,
  now: number,
  teams: readonly Team[],
  player: Player | null | undefined,
  fetch: Fetch,
) {
  if (!isIndividualRankScope(question)) return null;
  const q = question
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/[?!.~]+$/u, "");

  const slots = parseSlots(q, teams, player);
  if (!slots) return null;
  const { club, role, label, top, nth, n } = slots;
  const clarify = (answer: string) => ({ source: "unsure" as const, answer });
  if (!label) return role ? clarify("어떤 지표의 개인 순위를 볼까요? 예: 홈런, 타율, 탈삼진.") : null;
  if ((label === "승" || label === "승리") && role !== "투수" && role !== "선수") return null;
  const key = metrics[label];
  const hitter = role === "타자";
  const pitcher = role === "투수";
  if (label === "삼진" && !pitcher && !hitter)
    return clarify("타자의 삼진 순위와 투수의 탈삼진 순위 중 어느 쪽인가요?");
  const pitching = ["wins", "saves", "era", "so"].includes(key) && !(label === "삼진" && hitter);
  if (pitching ? hitter : pitcher) return null;
  // Keep existing AVG follow-up context and its established rendering.
  if (key === "avg" && !top && !nth && !club) return null;
  if (top && n > 10) return clarify("상위 목록은 한 번에 10명까지 요청해 주세요.");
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
    const stamp = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(at);
    if (!pool.length) {
      // A filtered empty list alone cannot distinguish missing stats from no qualifiers.
      if (key !== "era" || !club || player || eligible.length ||
          ids.size !== FULL_ENTRY_PITCHER_IDS.length || !FULL_ENTRY_PITCHER_IDS.every(id => ids.has(id)) ||
          !rows.some(row => row.team === club) ||
          !rows.every(row => [0, 1, "0", "1"].includes(row.qualifiedRate as number)) ||
          !rows.some(row => Number(row.qualifiedRate) === 1)) return hold;
      return {
        source: "kbo_structured" as const,
        answer: `${stamp} 기록실 기준, ${club} 투수 중 규정이닝을 채운 선수가 없습니다.`,
      };
    }
    const prefix = `${SUPPORTED_SEASON}시즌 ${stamp} 기준 ${club ? `${club} 선수 중` : "KBO"} ${pitching ? "투수" : "타자"} ${label === "era" ? "평균자책점" : label}${qualified ? ` (${qualified} 충족)` : ""}`;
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
    const selected = pool.filter((r) => (nth ? r.rank === n : r.rank <= n));
    if (!selected.length) return n <= pool.length ? ok(`${prefix}: 공동 순위로 ${n}위는 없습니다.`) : hold;
    if (selected.length > 20) return clarify("공동 순위가 많습니다. 구단이나 선수를 지정해 주세요.");
    return ok(
      `${prefix}: ${selected.map((r) => `${describe(r)} ${r.name}(${r.team}) ${score(r.value)}`).join(", ")}.`,
    );
  } catch {
    return hold;
  }
}
