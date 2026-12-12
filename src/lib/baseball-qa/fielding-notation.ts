const positions = ['', '투수', '포수', '1루수', '2루수', '3루수', '유격수', '좌익수', '중견수', '우익수'] as const;

const notation = /([1-9])\s*[-‐‑‒–—−]\s*([1-9])\s*[-‐‑‒–—−]\s*([1-9])/u;
const domain = /야구(?:에서)?/u;
const play = /더블\s*플레이|병살타?/u;
const context = new RegExp(`${domain.source}|${play.source}`, 'gu');
// Match a complete Korean word. Share inflections by grammatical role so a
// new spelling of a definition request doesn't also admit unrelated compounds.
// Nominals and question words share copula, sentence ending and politeness slots.
const copula = '(?:이?(?:야|지|죠|니|냐(?:고)?|에요)|인(?:가|지)|일까|입니까|임|예요)';
const nominalTail = `(?:${copula}|[이가은는을를도만])?요?`;
const definitionNoun = new RegExp(`^(?:뜻풀이|뜻|의미|설명|해석|풀이)${nominalTail}$`, 'u');
const interrogative = new RegExp(`^(?:뭐|뭔|무엇)(?:${nominalTail}|(?:데|게)요?)$`, 'u');
// Benefactive/honorific and tentative auxiliaries attach before final 요.
const give = '(?:주(?:라|렴|세요|시(?:겠어|죠)|실래)|줄래|줘)';
const auxiliary = `(?:${give}(?:봐)?|봐(?:줘)?|다오)`;
const requestVerb = new RegExp(`^(?:알려|가르쳐|설명해|해석해|풀이해|뜻해|의미해|풀어|읽어)(?:${auxiliary}|서)?요?$`, 'u');
const otherMeaning = /^(?:무슨|어떤|읽는|이란|란|궁금(?:해요?|합니다)?)$/u;
const isMeaningWord = (word: string) => definitionNoun.test(word) || interrogative.test(word) || requestVerb.test(word) || otherMeaning.test(word);

// Consume the whole request. Unknown topics or extra clauses cannot be hidden by
// a valid notation somewhere else in the sentence. Recognize meaning stems,
// independently of how politely (or tersely) the question is phrased.
function asksMeaning(text: string): boolean {
  const rest = text.replace(context, ' ').trim().replace(/[?？.!~]+$/u, '').trim();
  if (!rest) return true;
  // Whole colloquial phrases, not independent permissions for words such as
  // '법', '플레이' or '게' inside a different request.
  if (/^(?:(?:이|가|은|는)\s*)?(?:뭘까(?:요)?|어떤\s+플레이(?:야|인가요|예요)|읽는\s+법(?:\s+알려\s*(?:줘요?|주세요))?)$/u.test(rest)) return true;
  if (/^(?:이?라는\s+게|이\s+숫자(?:가|는)?)\s+(?:뭐야|뭐예요|뭔가요)$/u.test(rest)) return true;
  const words = rest.replace(/수비\s*번호[를는가]?/gu, ' ').trim().split(/\s+/u);

  // For a detached auxiliary, preserve only forms previously recognized after 해.
  const detachedRequest = /^해(?:줘|주)/u;
  const requestEnding = new RegExp(`^해${auxiliary}요?$`, 'u');
  const modifiers = /^(?:대체|어떻게|얘기해|이|이게|가|은|는|을|를|좀|한번|쉽게|자세히|부탁(?:해요?|드립니다)?|해|주(?:세요|실래요|시겠어요)|줘요?|소리(?:야|임|예요)?|말(?:이야|인가요)?)$/u;
  return words.some(isMeaningWord) && words.every(word => /^[가-힣]+$/u.test(word) && (isMeaningWord(word) || modifiers.test(word) || (detachedRequest.test(word) && requestEnding.test(word)))) &&
    !/(?:말고|말아|아니|아닌|않|없|몇|언제|누구|누가|얼마|기록|확률|최다|스코어|오늘|어제|내일|는데|지만|[하라]고|뜻과|의미와)/u.test(rest);
}

// Keep the play as an object or part of the quoted label, never erase it
// from an arbitrary clause. 야구에서 is a domain prefix, not a play.
const playObject = `(?:${play.source})[을를은는]`;
const domainPrefix = new RegExp(`^${domain.source}\\s*`, 'u');
const reasonPrefix = new RegExp(`^(?:${playObject}\\s*왜|왜(?:\\s*${playObject})?)(?:\\s*숫자로)?$`, 'u');
const quotedLabel = new RegExp(`^(?:(?:${play.source})\\s*)?이?라(?:고)?\\s*(.+)$`, 'u');
const ending = '(?:나|니|냐|죠|지|는데|는\\s*(?:거(?:야|지|예요|에요)|건가|건지|걸까|거임))';
const writingStem = '(?:쓰|적|표기하|기록하)';
const namingStem = '(?:부르|불리)';
const writingForm = '(?:써|적어|표기해|기록해|쓸까|적을까|표기할까|기록할까|씁니까|적습니까|표기합니까|기록합니까)';
const writingVerb = new RegExp(`^(?:${writingForm}|${writingStem}${ending})요?$`, 'u');
const namingVerb = new RegExp(`^(?:불러|불려|부를까|불릴까|부릅니까|불립니까|${namingStem}${ending})요?$`, 'u');
// 하다 by itself can ask about tactics. Only accept it after a quoted label.
const quotedVerb = new RegExp(`^(?:해|함|할까|합니까|하${ending})요?$`, 'u');
const reasonNoun = new RegExp(`^(?:${namingStem}|${writingStem}|하)는\\s*이유(?:가|는)?(?:\\s*(?:뭐|무엇|뭔)${nominalTail})?$`, 'u');

function asksNotationReason(before: string, after: string, digits: string[]): boolean {
  const prefix = before.trim().replace(/^(?:근데|그런데|그럼|그러면)\s*[,，]?\s*/u, '').replace(domainPrefix, '');
  const tail = after.trim().replace(/[?？.!~]+$/u, '').trim();
  const whyFirst = reasonPrefix.test(prefix);
  const quoted = quotedLabel.exec(tail);
  if (quoted) {
    const verb = quoted[1];
    if (!prefix && reasonNoun.test(verb)) return true;
    // A reported ending alone can be a fragment; require an explicit object.
    if (whyFirst && /[을를]/u.test(prefix) && /^(?:부르|하)냐고요?$/u.test(verb)) return true;
    if (!whyFirst && (prefix || !/^왜/u.test(verb))) return false;
    const predicate = whyFirst ? verb : verb.replace(/^왜\s*/u, '');
    return namingVerb.test(predicate) || writingVerb.test(predicate) || quotedVerb.test(predicate);
  }
  if (whyFirst) return writingVerb.test(/^처럼\s*숫자로\s*(.+)$/u.exec(tail)?.[1] ?? '');
  if (prefix) return false;
  const topic = /^(?:은|는|이|가)?\s*왜\s*(.+)$/u.exec(tail)?.[1];
  if (!topic) return false;
  const repeat = notation.exec(topic);
  if (repeat) return repeat.index === 0 && digits.every((d, i) => d === repeat[i + 1]) &&
    /^(?:이야|인가요|죠|이죠)$/u.test(topic.slice(repeat[0].length));
  if (/^숫자(?:야|인가요|죠|예요)$/u.test(topic)) return true;
  const manner = /^(그렇게|이렇게|숫자로)\s*(.+)$/u.exec(topic);
  return !!manner && (writingVerb.test(manner[2]) || (manner[1] !== '숫자로' && namingVerb.test(manner[2])));
}

export function fieldingNotationDefinition(question: string): string | null {
  const match = notation.exec(question);
  if (!match || match[1] === match[2] || match[2] === match[3]) return null;
  // Only strip the explicit domain prefix before a notation, not an isolated '용어'.
  const before = question.slice(0, match.index).replace(/^\s*야구\s+용어\s*$/u, '');
  const after = question.slice(match.index + match[0].length);
  // Explain the scoring convention only for a complete naming question.
  // Keep historical, tactical and multi-clause requests on their existing paths.
  const reason = asksNotationReason(before, after, match.slice(1));
  if (!reason && !asksMeaning(`${before} ${after}`)) return null;
  const order = match.slice(1).map(digit => positions[Number(digit)]).join(' → ');
  if (reason) {
    return `수비 위치마다 정해진 번호가 있어서 공을 처리한 순서대로 번호를 이어 적습니다. 따라서 ${match.slice(1).join('-')} 기록은 ${order} 순서로 공이 이어졌다는 뜻입니다.`;
  }
  return `${order} 순서로 공이 이어졌다는 수비 기록 표기입니다.` +
    (/병살|더블\s*플레이/u.test(question) ? ' 병살타에서는 이 수비로 두 명이 아웃됩니다.' : ' 숫자는 각 수비수의 포지션을 나타냅니다.');
}
