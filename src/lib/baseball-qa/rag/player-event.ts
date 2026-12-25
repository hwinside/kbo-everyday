import { projectPlayerDescriptiveRow, type RagEvidence } from "./retrieve";

// Only event prose gets a second chance. Never make the numeric validator trust
// model-generated years.
const AWARD = /신인왕|신인상|골든글러브|최우수선수상|MVP|한국시리즈 MVP/iu;
const GAME = /준플레이오프|플레이오프|한국시리즈|와일드카드|올스타전|개막전/gu;
const YEAR = /(?<![\p{N}.,+\-])(?:19|20)\d{2}(?=\s*(?:년(?![차간생대])|시즌))/gu;
const MASK = "〔수치 비공개〕";
const uncertain = /[@#]|이듬해|(?:다음|지난|전|이전|그다음)\s*(?:해|시즌|년도)|작년|올해|내년|예상|예측|전망|유력|가능성|소문|가정|거론|불발|실패|무산|아니|못했|놓쳤|노렸|내줬|취소|박탈|아쉽|도전|유보/u;

// Keep the result with its opening-day setup through filtering and ranking.
// Only the immediately following sentence can qualify, never a later game.
function openingContext(content: string): string {
  const boundary = /다\.(?:\[\d{1,3}\])*\s+(?=(?:하지만|그러나|그렇지만|다만)[,\s])/gu;
  const later = /\d\s*(?:년|월|일|시즌|차전|[./-]\s*\d)|다음\s*(?:날|경기|등판)|이튿날|이틀\s*뒤|그다음|이후\s*경기|개막전|올스타전|한국시리즈|플레이오프|와일드카드/u;
  return content.replace(boundary, (separator, offset: number) => {
    const lead = content.slice(0, offset).split(/(?<=[.!?。])\s+|\n+/u).at(-1);
    const [next] = content.slice(offset + separator.length).split(/(?<=[.!?。])\s+|\n+/u, 1);
    return lead?.includes("개막전") && !later.test(next) ? "다, " : separator;
  });
}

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
  const tradeJinx = jinx && qualifier === "트레이드";
  const focus = (text: string) => {
    if (tradeJinx) return /트레이드(?:되(?:는|던|었던)|된|를?당하는)?징크스/u.test(compact(text));
    if (jinx) return compact(text).includes(target);
    return game ? text.match(GAME)?.includes(game) === true : text.includes(topic);
  };
  const opening = game === "개막전" && !jinx;
  const minors = /[23이삼]\s*군|퓨[처쳐]스|육성군/u;
  const minorOpponent = /웨일즈|상무(?:야구단|피닉스)?(?=전|와|를|상대|개막전)|경찰(?:야구단|청)?(?=전|과|을|상대|개막전)/u;
  const minorAsk = minors.test(question) || minorOpponent.test(compact(question));
  const firstOnly = /(?:^|[^\d])1\s*군/u.test(question);
  const transform = (raw: string, chapterYear?: string) => {
    if (tradeJinx && !focus(raw)) return "";
    if (opening) {
      if (!focus(raw)) return "";
      const starter = raw.match(/개막전\s*선발\s*\S*(?:은|는)\s*(\S+?)에게/u);
      if (starter && starter[1] !== playerName) return "";
      const minor = minors.test(raw) || minorOpponent.test(compact(raw));
      if ((minorAsk && !minor) || (firstOnly && minor)) return "";
      if (minor && !minors.test(raw)) raw = raw.replace(/개막전/gu, "퓨처스 개막전");
      raw = raw.replace(/2\s*군|퓨쳐스/gu, "퓨처스");
    }
    // Both halves of a contrast matter, even when only the lead names the event.
    if (jinx && (game || qualifier.endsWith("전")) && raw.includes("징크스") && !focus(raw)) return "";
    const gamesInText = raw.match(GAME);
    // A back-reference continues an earlier jinx; it does not name this game.
    if (jinx && gamesInText && /(?:^|\s)(?:그|이|해당|이런)\s*징크스/u.test(raw)) return "";
    if (game && gamesInText && (new Set(gamesInText).size !== 1 || !focus(raw) || uncertain.test(raw))) return "";
    if (raw.includes(MASK)) return raw;
    const years = raw.match(YEAR) ?? [];
    if (!chapterYear && requested.length && (years.length || focus(raw)) && (years.length !== 1 || years[0] !== requested[0])) return "";
    if (!/\p{N}/u.test(raw)) return raw;
    // Keep surrounding prose, never a box score, a table or a magnitude claim.
    if (/[|｜]/u.test(raw)) return "";
    const caption = game && focus(raw) && /(?:홈런|안타|탈삼진|호수비|끝내기|역전타)$/u.test(raw);
    if (!caption && !/(?:다|요|함)[.!?。]?$/u.test(raw)) return "";
    const sentence = mask(raw) + (caption ? " 장면입니다." : "");
    return sentence;
  };
  const sentence = Object.assign(transform, { focus });
  const project = Object.assign((row: RagEvidence) => {
    // Season chapters are normally record-only. Admit only direct opening-day
    // prose from the chapter itself, never nested tables or other games.
    if (opening) row = { ...row, content: openingContext(row.content) };
    if (opening && minors.test(row.sectionPath)) {
      if (firstOnly) return "";
      row = { ...row, content: row.content.replace(/(?<!퓨처스 )개막전/gu, "퓨처스 개막전") };
    }
    const chapter = opening && row.sectionPath.match(/\/선수 경력\/(\d{4})년$/u);
    if (!chapter) return projectPlayerDescriptiveRow(row, false, sentence);
    if (requested.length && requested[0] !== chapter[1]) return "";
    const direct = Object.assign((text: string) => {
      if (!focus(text) || /[|｜]/u.test(text)) return "";
      const years = text.match(YEAR) ?? [];
      if (years.some(y => y !== chapter[1])) return "";
      // 출전해 is a verb, not 전해 (previous year). Preserve the event
      // without letting the numeric mask swallow a positive hit or its negation.
      const prose = text.replace(/출전해(?=\s)/gu, "출전하여")
        .replace(/(?<![\d.])0(안타|타점|득점)/gu, "무$1")
        .replace(/(?<![\d.])[1-9]\d*(?=안타|타점|득점)/gu, "");
      return transform(prose, chapter[1]);
    }, { focus });
    return projectPlayerDescriptiveRow({ ...row, sectionPath: row.sectionPath.slice(0, chapter.index) + "/선수 경력" }, false, direct);
  }, { prioritizes: opening
    ? (text: string) => focus(text) && (minorAsk || !minors.test(text)) && /출전|등판|안타|타점|득점|홈런|도루|선발로|대주자|탈삼진|호투|실점/u.test(text)
    : focus });
  function unsafeAnswer(answer: string, rows: RagEvidence[]) {
    if (/수치[^.!?。]{0,20}(?:비공개|공개되지|가려)|비공개(?:된)?수치/u.test(compact(answer))) return true;
    if (opening) {
      const hits = rows.flatMap(row => row.content.split(/(?<=[.!?。])\s+|\n/u)).filter(focus);
      const labelled = minors.test(answer);
      if (labelled && !hits.some(text => minors.test(text))) return true;
      if (!labelled && (minorAsk || minorOpponent.test(compact(answer)) || hits.every(text => minors.test(text)))) return true;
    }
    if (jinx) {
      // A nearby game is not itself the name of the jinx.
      const namedGames = (s: string) => [...compact(s).matchAll(GAME)]
        .filter(m => /^(?:에서(?:만)?(?:부진하|약하|지)는)?징크스/u.test(m.input.slice(m.index + m[0].length)))
        .map(m => m[0]);
      const supported = new Set(rows.flatMap(row => namedGames(row.content)));
      if (namedGames(answer).some(g => !supported.has(g))) return true;
    }
    return AWARD.test(answer) || answer.includes("수상");
  }
  // Ask the same evidence question for equivalent phrasing, not for transfer details.
  const modelQuestion = tradeJinx && /^징크스(?:가|는)?(?:뭐야|뭐예요|뭔가요|무엇인가요)[?!.]*$/u.test(compact(question).slice(before.length))
    ? `${playerName} 트레이드 징크스 있어?` : question;
  return { project, unsafeAnswer, focus, requiresDirect: opening || tradeJinx, modelQuestion };
}
