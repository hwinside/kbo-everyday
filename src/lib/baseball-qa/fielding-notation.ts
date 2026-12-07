const positions = ['', '투수', '포수', '1루수', '2루수', '3루수', '유격수', '좌익수', '중견수', '우익수'] as const;

const notation = /([1-9])\s*[-‐‑‒–—−]\s*([1-9])\s*[-‐‑‒–—−]\s*([1-9])/u;
const context = /야구(?:에서)?|더블\s*플레이|병살타?/gu;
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
  // Match complete words: a shared prefix does not turn a team or player question into a definition.
  const meaning = /^(?:무슨|어떤|무엇(?:인가요|이야|을)?|뭐(?:야|예요|에요|임|냐(?:고)?|게|를|지)?|뭔(?:가요|데요?|지)?|(?:뜻|의미)(?:이야|인가요|이지|이에요|예요|이죠|인지|은|는|을|를|해요?)?|(?:설명|해석|풀이)(?:을|를|해(?:줘요?|주세요|요)?)?|풀어(?:서|줘요?|주세요)?|읽는|읽어(?:요|줘요?|주세요)?|(?:알려|가르쳐)(?:줘요?|주세요)?|이란|란|궁금(?:해요?|합니다)?)$/u;
  const modifiers = /^(?:대체|어떻게|얘기해|이|이게|가|은|는|을|를|좀|한번|쉽게|자세히|부탁(?:해.*|드립니다)?|해(?:줘.*|주.*)?|주(?:세요|실래요|시겠어요)|줘요?|소리(?:야|임|예요)?|말(?:이야|인가요)?)$/u;
  return words.some(word => meaning.test(word)) && words.every(word => /^[가-힣]+$/u.test(word) && (meaning.test(word) || modifiers.test(word))) &&
    !/(?:말고|말아|아니|아닌|않|없|몇|언제|누구|누가|얼마|기록|확률|최다|스코어|오늘|어제|내일|는데|지만|[하라]고|뜻과|의미와)/u.test(rest);
}

export function fieldingNotationDefinition(question: string): string | null {
  const match = notation.exec(question);
  if (!match || match[1] === match[2] || match[2] === match[3]) return null;
  // Only strip the explicit domain prefix before a notation, not an isolated '용어'.
  const before = question.slice(0, match.index).replace(/^\s*야구\s+용어\s*$/u, '');
  const after = question.slice(match.index + match[0].length);
  if (!asksMeaning(`${before} ${after}`)) return null;
  const order = match.slice(1).map(digit => positions[Number(digit)]).join(' → ');
  return `${order} 순서로 공이 이어졌다는 수비 기록 표기입니다.` +
    (/병살|더블\s*플레이/u.test(question) ? ' 병살타에서는 이 수비로 두 명이 아웃됩니다.' : ' 숫자는 각 수비수의 포지션을 나타냅니다.');
}
