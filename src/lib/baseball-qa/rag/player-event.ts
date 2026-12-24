import { projectPlayerDescriptiveRow, type RagEvidence, type RagPlayerCandidate } from "./retrieve";

// Only event prose gets a second chance. Never make the numeric validator trust
// model-generated years. An unambiguous date is rendered by the server instead.
const AWARD = /신인왕|신인상|골든글러브|최우수선수상|MVP|한국시리즈 MVP/giu;
const GAME = /준플레이오프|플레이오프|한국시리즈|와일드카드|올스타전|개막전/gu;
const YEAR = /(?<![\p{N}.,+\-])(?:19|20)\d{2}(?=\s*(?:년(?![차간생대])|시즌))/gu;
const MASK = "〔수치 비공개〕";
const uncertain = /[@#]|이듬해|(?:다음|지난|전|이전|그다음)\s*(?:해|시즌|년도)|작년|올해|내년|예상|예측|전망|유력|가능성|소문|가정|거론|불발|실패|무산|아니|못했|놓쳤|노렸|내줬|취소|박탈|아쉽|도전|유보/u;

function mask(text: string): string {
  return text.replace(/(?:\p{N}+(?:[.,:]\p{N}+)*|\.\p{N}+)(?:차전|회\s*[초말]|점|번|개|타수|안타|이닝|승|패|할|푼|리|년차|년도?|시즌|%)?/gu, MASK);
}

function confirmedAward(text: string, player: string, award: string): boolean {
  if (uncertain.test(text) || /데뷔|이적|트레이드|입단|우승|은퇴|복귀|첫승|첫 승/u.test(text)) return false;
  // A nomination and a final result may be contrasted within one sentence.
  // A candidate clause alone is never enough, even if it names the player.
  const result = text.split(/(?:지만|으나|는데)[, ]+/u).at(-1)!;
  const direct = result.replaceAll(player, "@").replaceAll(award, "#");
  if (/후보|예비|경쟁|투표/u.test(direct)) return false;
  const mentions = text.match(AWARD) ?? [];
  if (mentions.length > 1 && (mentions.length !== 2 || !text.includes(`${award} 후보`))) return false;
  if (/#(?:은|는|이|가)\s*(?:[가-힣A-Z]+ 소속인 )?@(?:이|가) (?:되었다|됐다|차지했다)[.!。]?$/u.test(direct)) return true;
  if (mentions.length !== 1) return false;
  return /^(?:@(?:은|는|이|가)\s*)?(?:(?:19|20)\d\d\s*(?:년도?|시즌)(?:에|에는)?\s*)?(?:@(?:은|는|이|가)\s*)?(?:KBO\s*(?:리그\s*)?)?#(?:을|를|에|으로)?\s*(?:수상했다|수상하였다|받았다|거머쥐었다|선정됐다|선정되었다|뽑혔다|차지했다)[.!。]?$/u.test(direct);
}

export function playerEventScope(question: string, player: RagPlayerCandidate) {
  const awards = question.match(AWARD) ?? [];
  const games = question.match(GAME) ?? [];
  const award = awards[0];
  const game = games[0];
  const topic = award ?? game ?? question.match(/징크스|포스트시즌|가을야구/u)?.[0];
  if (!topic || awards.length + games.length > 1 || /별명|별칭|닉네임|몇 개|몇 승|타율|평균자책|홈런 수|순위|등번호/u.test(question)) return null;
  const requested = question.match(YEAR) ?? [];
  const when = /언제|몇\s*(?:년|시즌)|어느\s*(?:해|시즌)|연도/u.test(question);
  const facts = new Map<string, { year: string; sentence: string; url: string }>();
  let ambiguous = false;
  let mentioned = false;
  let confirmed = false;
  const project = (row: RagEvidence) => projectPlayerDescriptiveRow(row, false, raw => {
    if (!raw.includes(topic)) return raw;
    mentioned = true;
    if (raw.includes(MASK)) return raw;
    const years = raw.match(YEAR) ?? [];
    const year = years[0];
    if (requested.length && (!year || years.length !== 1 || requested[0] !== year)) return "";
    if (award) {
      if (!confirmedAward(raw, player.name, award)) return "";
      confirmed = true;
    }
    if (game && (raw.match(GAME)?.length !== 1 || raw.match(GAME)?.[0] !== game || uncertain.test(raw))) return "";
    if (!/\p{N}/u.test(raw)) return raw;
    // Keep surrounding prose, never a box score, a table or a magnitude claim.
    if (/[|｜]|타율|평균자책|출루율|장타율|승률|OPS|WHIP/u.test(raw)) return "";
    const caption = game && /(?:홈런|안타|탈삼진|호수비|끝내기|역전타)$/u.test(raw);
    if (!caption && !/(?:다|요|함)[.!?。]?$/u.test(raw)) return "";
    const sentence = mask(raw) + (caption ? " 장면입니다." : "");
    if (when && (award || game)) {
      const otherAwards = raw.match(AWARD) ?? [];
      const oneEvent = award ? otherAwards.every(item => item === award) && !raw.replace(/개막전\s*미디어데이/gu, "미디어데이").match(GAME)
        : !otherAwards.length && !/데뷔|이적|우승|입단|은퇴|복귀/u.test(raw)
          && /^(?:@(?:은|는|이|가)\s*)?(?:19|20)\d\d\s*(?:년|시즌)\s*(?:@(?:은|는|이|가)\s*)?#(?:에|에서)\s*(?:선발로\s*)?(?:출전|등판|출장|활약)했다[.!。]?$/u
            .test(raw.replaceAll(player.name, "@").replace(game!, "#")) && raw.includes(player.name);
      if (!oneEvent || years.length !== 1 || !year || /(?:19|20)\d{2}.*(?:19|20)\d{2}/u.test(raw)) ambiguous = true;
      else facts.set(JSON.stringify([row.canonicalUrl, raw]), { year, sentence, url: row.canonicalUrl });
    }
    return sentence;
  });
  function resolve(rows: RagEvidence[]) {
    if (award && mentioned && !confirmed) return null;
    if (when && mentioned && /후보|예측|전망|가능성|예상|최초|처음|마지막|최근|몇 월|몇 일/u.test(question)) return null;
    if (!when || !mentioned || (!award && !game)) return undefined;
    const matches = [...facts.values()];
    if (ambiguous || requested.length > 1 || new Set(matches.map(f => f.year)).size !== 1) return null;
    for (const fact of matches) {
      const row = rows.find(r => r.canonicalUrl === fact.url && r.content.includes(fact.sentence));
      if (!row) continue;
      const answer = award ? `${player.name} 선수는 ${fact.year}년 ${award} 수상자입니다.`
        : `${player.name} 선수는 ${fact.year}년 ${game}에 출전했습니다.`;
      return { answer, row };
    }
    return null;
  }
  function unsafeAnswer(answer: string) {
    if (answer.includes(MASK)) return true;
    const claims = answer.match(AWARD) ?? [];
    if (!claims.length && !answer.includes("수상")) return false;
    return !confirmed || when || claims.some(claim => claim !== award);
  }
  return { project, resolve, unsafeAnswer };
}
