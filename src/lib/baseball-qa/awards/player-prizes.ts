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
  // Check before removing the prize: 리그MVP can consume part of 메이저리그.
  if (/메이저|마이너리그|빅리그|mlb|엠엘비|npb|엔피비|cpbl|미국|일본|대만|해외|외국리그|내셔널리그|아메리칸리그/u.test(q)) {
    return { ...hold, answer: "KBO 수상 표로는 해외 리그 수상 여부를 확인할 수 없습니다." };
  }
  const detail = /연봉|몸값|계약금/u.test(rest) ? "연봉·계약 금액"
    : /포지션|수비위치|어느부문|무슨부문|어떤부문/u.test(rest) ? "포지션·수상 부문"
    : /몇개로|몇승|몇패|몇경기|몇타|몇점|승수|승률|구속|홀드|세이브|몇이닝|탈삼진|안타|도루|ops|era|whip|성적|타율|홈런|타점|평균자책|방어율/u.test(rest) ? "성적" : null;
  // A title before a player's name need not scope the stats to the award season.
  if (detail === "성적") {
    const atAward = /(?<!어)때|당시|받(?:은|던|았던)(?:해|시즌)|받고|수상한해|수상한시즌|수상시즌|수상연도|탔던해|탄해/u.test(rest)
      || q.includes(`${term}시즌`) || /(?:으?로|치고|찍고|기록하고)(?:됐|되|받|탔|수상)/u.test(rest);
    if (!atAward) return null;
  }
  if (detail) return { ...hold, answer: `수상 연도 자료만으로는 질문하신 ${detail} 정보를 확인할 수 없습니다.` };
  // A game MVP, a monthly award or a prediction is not a regular-season MVP.
  if (/월간|퓨처스|플레이오프|경기|올림픽|아시안게임|시범|월드|일간|주간|데일리|준플|올스타|포스트|코시|한국시리즈|야구대회|올해의|투표|예측|전망|될까|받을|받나|가능|후보|도전|탈까/u.test(rest)) return hold;
  if (/예상|누가|누구|아시아|왜|이유|기준|자격|뜻|비교|상금|득표|투표율|어떻게|경쟁|논란|가능성|조건|규정|정의|선정과정|수상소감|어떤선수|선수소개|프로필|플레이스타일/u.test(rest)) return null;
  const season = rest.match(/(?<!\d)((?:19|20)\d{2})(?:년도?|시즌)/u);
  const year = season ? Number(season[1]) : null;
  if (year !== null && (year < 1982 || year > table.through || /부터|까지|이후|이전|당시|년생|년차|월|일자|전후|다음해|[∼–-]/u.test(rest) || /\d(?:년도?|시즌)?\s*~/u.test(question))) return hold;
  const scope = season ? rest.replace(season[0], "") : rest;
  if (targets.length !== 1 || matches.length !== 1 || /\d|올해|이번|작년|지난|내년|올시즌|최근|최초|처음|마지막|몇월|며칠|몇일|[~∼]/u.test(scope)) return hold;
  const kind = /신인/u.test(term) ? "rookie" : /골/u.test(term) ? "gg" : /한국시리즈|코시|ks/u.test(term) ? "ks" : "mvp";
  // Report rows under the registered name, not a career total attributed to one identity.
  const rows = table.rows.filter(([key,, who]) => key === kind && who === name)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const inSeason = rows.filter(row => Number(row[1]) === year);
  const correction = year !== null && rows.length > 0 && !inSeason.length ? `${year}년이 아니라 ` : "";
  const entries = (inSeason.length ? inSeason : rows).map(([, year,, club]) => `${year}년(${kind === "gg" ? "시상 당시" : "당시"} ${club})`);
  const answer = entries.length
    ? `KBO 공식 표에서 ${name} 이름으로 기록된 ${labels[kind]} 수상 내역: ${correction}${entries.join(", ")}.`
    : `KBO 공식 표(1982~${table.through} 시즌)에 ${name} 이름으로 등록된 ${labels[kind]} 수상 기록이 없습니다.`;
  return { source: "kbo_structured" as const, answer, sourceUrl: table.sources[kind === "gg" ? 2 : kind === "ks" ? 1 : 0] };
}
