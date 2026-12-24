import table from "@/../data/baseball-qa/kbo-player-prizes.json";
import type { PlayerRef } from "../pipeline";

const labels = { rookie: "신인상", gg: "골든글러브", ks: "한국시리즈 MVP", mvp: "정규시즌 MVP" };
const winners = new Set(table.rows.map(row => String(row[2])));
const prize = /(?:한국시리즈|코시|ks)(?:최우수선수상?|mvp|엠브이피)|(?:정규시즌|정규리그|시즌|리그)?(?:최우수선수상?|mvp|엠브이피)|신인왕|신인상|골든글러브|골글/giu;
const hold = { source: "history_hold", answer: "해당 선수의 수상 연도를 정확히 확인할 수 없습니다." } as const;

// This lookup is the inverse of the season→winner lookup. Never fall through
// to the current-season winner if the named player's identity is ambiguous.
export function playerPrizeYears(question: string, players: PlayerRef[]) {
  const q = question.normalize("NFKC").toLowerCase().replace(/[\s?!.,~]/gu, "");
  const matches = q.match(prize);
  if (!matches) return null;
  const names = new Set([...winners, ...players.map(p => p.name)]);
  const hits = [...names].filter(n => n.length >= 2 && q.includes(n.toLowerCase()));
  const targets = hits.filter(n => !hits.some(other => other !== n && other.includes(n)));
  if (!targets.length) return null;
  const name = targets[0];
  const term = matches[0];
  const rest = q.replace(name.toLowerCase(), "").replace(term, "");
  // A game MVP, a monthly award or a prediction is not a regular-season MVP.
  if (/월간|퓨처스|플레이오프|일본|mlb|경기|올림픽|아시안게임|시범|월드|일간|주간|데일리|준플|올스타|포스트|코시|한국시리즈|야구대회|올해의|투표|예측|전망|될까|받을|받나|가능|후보|도전|탈까/u.test(rest)) return hold;
  if (/예상|누가|누구|아시아|왜|이유|기준|자격|뜻|비교|성적|타율|홈런|타점|평균자책|방어율|상금|득표|투표율|어떻게|경쟁|논란|가능성|조건|규정|정의|선정과정|수상소감/u.test(rest)) return null;
  if (targets.length !== 1 || matches.length !== 1 || /\d|올해|이번|작년|지난|내년|올시즌|최근|최초|처음|마지막|몇월|며칠|몇일|[~∼]/u.test(rest)) return hold;
  const kind = /신인/u.test(term) ? "rookie" : /골/u.test(term) ? "gg" : /한국시리즈|코시|ks/u.test(term) ? "ks" : "mvp";
  // Report rows under the registered name, not a career total attributed to one identity.
  const rows = table.rows.filter(([key,, who]) => key === kind && who === name)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const entries = rows.map(([, year,, club]) => `${year}년(당시 ${club})`);
  const answer = entries.length
    ? `KBO 공식 표에서 ${name} 이름으로 기록된 ${labels[kind]} 수상 내역: ${entries.join(", ")}.`
    : `KBO 공식 표(1982~${table.through} 시즌)에 ${name} 이름으로 등록된 ${labels[kind]} 수상 기록이 없습니다.`;
  return { source: "kbo_structured" as const, answer, sourceUrl: table.sources[kind === "gg" ? 2 : kind === "ks" ? 1 : 0] };
}
