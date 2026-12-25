import { projectPlayerDescriptiveRow, type RagEvidence } from "./retrieve";

// Only event prose gets a second chance. Never make the numeric validator trust
// model-generated years.
const AWARD = /신인왕|신인상|골든글러브|최우수선수상|MVP|한국시리즈 MVP/iu;
const GAME = /준플레이오프|플레이오프|한국시리즈|와일드카드|올스타전|개막전/gu;
const YEAR = /(?<![\p{N}.,+\-])(?:19|20)\d{2}(?=\s*(?:년(?![차간생대])|시즌))/gu;
const MASK = "〔수치 비공개〕";
const uncertain = /[@#]|이듬해|(?:다음|지난|전|이전|그다음)\s*(?:해|시즌|년도)|작년|올해|내년|예상|예측|전망|유력|가능성|소문|가정|거론|불발|실패|무산|아니|못했|놓쳤|노렸|내줬|취소|박탈|아쉽|도전|유보/u;

function mask(text: string): string {
  return text.replace(/(?:\p{N}+(?:[.,:]\p{N}+)*|\.\p{N}+)(?:차전|회\s*[초말]|점|번|개|타수|안타|이닝|승|패|할|푼|리|년차|년도?|시즌|%)?/gu, MASK);
}

export function playerEventScope(question: string, playerName: string) {
  const awards = question.match(AWARD) ?? [];
  const games = question.match(GAME) ?? [];
  const game = games[0];
  const topic = game ?? question.match(/징크스|포스트시즌|가을야구/u)?.[0];
  if (!topic || awards.length || games.length > 1 || /별명|별칭|닉네임|몇 개|몇 승|타율|평균자책|홈런 수|순위|등번호/u.test(question)) return null;
  const requested = question.match(YEAR) ?? [];
  if (requested.length > 1 || /언제|몇\s*(?:년|시즌)|어느\s*(?:해|시즌)|연도/u.test(question)) return null;
  // A game mentioned in an account of an opponent jinx is not a game jinx.
  // Require the qualifier to name the jinx, not merely occur in the same row.
  const compact = (s: string) => s.toLowerCase().replace(/\s+/gu, "");
  const jinx = question.includes("징크스");
  const before = compact(question).split("징크스")[0];
  const name = compact(playerName);
  const qualifier = before.includes(name)
    ? before.replace(name, "").replace(/^(?:선수)?(?:에게|한테|은|는|이|가|의)?/u, "") : before;
  const target = `${qualifier.replace(/^2년차$/u, "소포모어")}징크스`;
  const focus = (text: string) => {
    if (jinx) return compact(text).includes(target);
    return game ? text.match(GAME)?.includes(game) === true : text.includes(topic);
  };
  const transform = (raw: string) => {
    // Both halves of a contrast matter, even when only the lead names the event.
    if (jinx && (game || qualifier.endsWith("전")) && raw.includes("징크스") && !focus(raw)) return "";
    const gamesInText = raw.match(GAME);
    if (game && gamesInText && (new Set(gamesInText).size !== 1 || !focus(raw) || uncertain.test(raw))) return "";
    if (raw.includes(MASK)) return raw;
    const years = raw.match(YEAR) ?? [];
    if (requested.length && (years.length || focus(raw)) && (years.length !== 1 || years[0] !== requested[0])) return "";
    if (!/\p{N}/u.test(raw)) return raw;
    // Keep surrounding prose, never a box score, a table or a magnitude claim.
    if (/[|｜]/u.test(raw)) return "";
    const caption = game && focus(raw) && /(?:홈런|안타|탈삼진|호수비|끝내기|역전타)$/u.test(raw);
    if (!caption && !/(?:다|요|함)[.!?。]?$/u.test(raw)) return "";
    const sentence = mask(raw) + (caption ? " 장면입니다." : "");
    return sentence;
  };
  const sentence = Object.assign(transform, { focus });
  const project = Object.assign((row: RagEvidence) => projectPlayerDescriptiveRow(row, false, sentence),
    { prioritizes: focus });
  function unsafeAnswer(answer: string, rows: RagEvidence[]) {
    if (/수치(?:는|가|를|의|값은?)?비공개|비공개(?:된)?수치/u.test(compact(answer))) return true;
    if (jinx) {
      // A nearby game is not itself the name of the jinx.
      const namedGames = (s: string) => [...compact(s).matchAll(GAME)]
        .filter(m => /^징크스/u.test(m.input.slice(m.index + m[0].length)))
        .map(m => m[0]);
      const supported = new Set(rows.flatMap(row => namedGames(row.content)));
      if (namedGames(answer).some(g => !supported.has(g))) return true;
    }
    return AWARD.test(answer) || answer.includes("수상");
  }
  return { project, unsafeAnswer, focus };
}
