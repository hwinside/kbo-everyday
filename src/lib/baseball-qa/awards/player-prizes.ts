import table from "@/../data/baseball-qa/kbo-player-prizes.json";
import type { PlayerRef } from "../pipeline";

const labels = { rookie: "신인상", gg: "골든글러브", ks: "한국시리즈 MVP", mvp: "정규시즌 MVP" };
const winners = new Set(table.rows.map(row => String(row[2])));
const prize = /(?:한국시리즈|코시|ks)(?:최우수선수상?|mvp|엠브이피)|(?:정규시즌|정규리그|시즌|리그)?(?:최우수선수상?|mvp|엠브이피)|신인왕|신인상|골든글러브|골글/giu;
const hold = { source: "history_hold", answer: "해당 선수의 수상 연도를 정확히 확인할 수 없습니다." } as const;

// A title alone is a shorthand lookup. With more context require a question
// about the award itself, not just a title modifying the player's name.
function asksForAward(scope: string) {
  if (/트레이드|이적|방출|지명|부상|수술|입단|계약|군대|입대|전역|복귀|나이|년생|년차/u.test(scope)) return false;
  // A bare title query can contain a request, a time/count and inflections in
  // any order. Strip those, but leave a different subject (e.g. 별명) intact.
  const remainder = scope
    .replace(/kbo|한국프로야구|선수|수상자?|시상|선정|이력|내역|기록|경력|경험|여부|유무/gu, "")
    .replace(/언제|횟수|연도별?|년도별?|시즌|전부|모두|전체|통산|역대|지금까지|차례|몇|총|번째?|회|개|년/gu, "")
    .replace(/혹시|아직|진짜|정말|알려|말해|보여|정리|궁금|그게|받[은았는던긴]?|탔|탄|땄|딴|했|됐|된|해|적|거|것|게|있|없|맞|아니|못|안|다/gu, "");
  if (/^[은는이가의도을를에야아어요지나까죠더라던냐임음였었인예줘주세봐좀으로]*$/u.test(remainder)) return true;
  const text = scope.replace(/kbo|한국프로야구|선수/gu, "").replace(/^[은는이가의도을를에]+/u, "");
  if (/^(?:수상자?)?(?:야|였어|였나|었어|었나|인가요?|지|죠|맞아|맞지|아니야|임|냐|예요|에요|알려줘)?$/u.test(text)) return true;
  if (/수상(?:여부|횟수|이력|내역|기록|시기|연도|경력)|(?:받은|받았던|탄|탔던|수상한)(?:해|연도|년도|시즌)/u.test(text)) return true;
  if (/^(?:통산|총|역대|수상|지금까지|전체)*(?:언제(?:야|지|예요|인가요|였어|였지|죠|임|에요|인지알려줘)?$|언제(?:받|탔|땄|수상|됐|선정)|몇(?:년|시즌|번|회|개|차례))/u.test(text)) return true;
  // A predicate about winning, not the adjective in “신인왕 받았던 문동주 키”.
  return /(?:받았|탔|땄|수상했|선정됐|됐)(?!던)|받은적|탄적|수상한적|수상자맞|수상자였/u.test(text)
    || /^(?:수상)?(?:있|없|맞|아니|였|었)/u.test(text);
}

// Strip only a leading title for the roster's name-first lookup.
export function withoutPrizeTitle(question: string) {
  const q = question.replace(/\s/gu, "");
  const term = q.match(prize)?.[0];
  return term && q.startsWith(term) ? q.slice(term.length).replace(/^(?:받은|수상자|출신)/u, "") : question;
}

// Only a verified positive row may substitute for missing profile evidence.
export function awardProfileFallback(question: string, player: PlayerRef) {
  const q = question.normalize("NFKC").replace(/[\s?!.,~]/gu, "");
  const term = q.match(prize)?.[0];
  if (!term || !q.includes(player.name)) return null;
  const rest = q.replace(term, "").replace(player.name, "");
  if (!/^(?:받은|수상자|출신)?(?:은|는|이|가)?(?:어떤선수(?:야|인가요|예요|에요|인지알려줘)?|(?:선수)?소개(?:해줘|해주세요)?|프로필(?:알려줘)?)$/u.test(rest)) return null;
  const result = lookupPrize(`${player.name} ${term}`, [player], true);
  return result?.source === "kbo_structured"
    ? `선수 소개 대신 확인된 수상 내역을 알려드릴게요. ${result.answer}` : null;
}

// This lookup is the inverse of the season→winner lookup. Never fall through
// to the current-season winner if the named player's identity is ambiguous.
export function playerPrizeYears(question: string, players: PlayerRef[]) {
  return lookupPrize(question, players, false);
}

function lookupPrize(question: string, players: PlayerRef[], requireWin: boolean) {
  const normalized = question.normalize("NFKC").toLowerCase();
  const compact = (text: string) => text.replace(/[\s?!.,~]/gu, "");
  const q = compact(normalized);
  const matches = q.match(prize);
  if (!matches) return null;
  const names = new Set([...winners, ...players.map(p => p.name)]);
  // Keep 수상 separate so the last two syllables of a name plus 수 cannot
  // become a second roster hit (유한준 수상 → 한준수).
  // Split before compacting: 김현수 상 must keep the last syllable of 김현수.
  const subject = compact(normalized.replace(/수상/gu, "|"));
  const hits = [...names].filter(n => n.length >= 2 && subject.includes(n.toLowerCase()));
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
      || q.includes(`${term}시즌`) || /(?:으?로|치고|찍고|하고|쳐서|넘겨서?|넘기고|거두고|올리고|때리고|해서)(?:됐|되|받|탔|수상)/u.test(rest);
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
  // 몇 번 달아 asks for a jersey, unlike 몇 번 받았어 (award count).
  if (!requireWin && /^(?:출신|수상자|받은)?[은는이가]?(?:등번호)?몇번(?:을)?(?:달아|달고(?:있어|뛰어)|달았어|다니|써|썼어|쓰고있어)(?:요)?$/u.test(rest)) {
    const roster = players.filter(player => player.name === name);
    if (roster.length > 1 && roster.every(p => p.team && p.backNo && /^\d{1,3}$/u.test(p.backNo))) {
      const entries = roster.map(p => `${p.team} ${p.backNo}번`);
      return { source: "kbo_structured" as const, answer: `현재 KBO 로스터에서 ${name} 선수의 등번호는 ${entries.join(", ")}입니다.` };
    }
    const number = roster.length === 1 ? roster[0].backNo : null;
    if (number && /^\d{1,3}$/u.test(number)) {
      return { source: "kbo_structured" as const, answer: `${name} 선수의 등번호는 ${number}번입니다.` };
    }
    return { ...hold, answer: `현재 KBO 로스터에서 ${name} 선수의 등번호를 확인할 수 없습니다.` };
  }
  // A leading title may describe the player. For name-first queries preserve
  // the established lookup after the shared scope and stat guards above.
  if (q.indexOf(term) < q.indexOf(name.toLowerCase()) && !asksForAward(scope)) return null;
  const kind = /신인/u.test(term) ? "rookie" : /골/u.test(term) ? "gg" : /한국시리즈|코시|ks/u.test(term) ? "ks" : "mvp";
  // Report rows under the registered name, not a career total attributed to one identity.
  const rows = table.rows.filter(([key,, who]) => key === kind && who === name)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (requireWin && !rows.length) return null;
  const inSeason = rows.filter(row => Number(row[1]) === year);
  const correction = year !== null && rows.length > 0 && !inSeason.length ? `${year}년이 아니라 ` : "";
  const entries = (inSeason.length ? inSeason : rows).map(([, year,, club]) => `${year}년(${kind === "gg" ? "시상 당시" : "당시"} ${club})`);
  const answer = entries.length
    ? `KBO 공식 표에서 ${name} 이름으로 기록된 ${labels[kind]} 수상 내역: ${correction}${entries.join(", ")}.`
    : `KBO 공식 표(1982~${table.through} 시즌)에 ${name} 이름으로 등록된 ${labels[kind]} 수상 기록이 없습니다.`;
  return { source: "kbo_structured" as const, answer, sourceUrl: table.sources[kind === "gg" ? 2 : kind === "ks" ? 1 : 0] };
}
