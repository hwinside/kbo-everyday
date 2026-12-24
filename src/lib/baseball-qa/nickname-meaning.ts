// Reviewed nickname senses, not player aliases. Never bind an ambiguous nickname
// (e.g. 또치) to an individual or use this dictionary for current facts.
// Source: indexed player documents, 2026-12-24. Keep the document owner and
// answer together: the same string can occur in a teammate's document.
const meanings = [
  // namu:player:65653
  ["호라웃", "김호령", "김호령의 이름과 마이크 트라웃의 이름을 합친 별명입니다."],
  // namu:player:69508
  ["갓드래곤워터", "신윤후", "신윤후의 개명 전 이름인 신용수의 세 글자를 각각 영어로 옮겨 만든 별명입니다."],
  // namu:player:54263
  ["택쪽이", "김택연", "김택연의 행동이 금쪽이 같다고 해서 붙은 별명입니다."],
  // namu:player:51897
  ["문학차은우", "조병현", "조병현의 훈훈한 외모에서 나온 별명입니다."],
] as const;

export function nicknameMeaning(question: string): string | null {
  const text = question.normalize("NFKC").replace(/\s+/gu, "").replace(/[?!.]+$/u, "");
  for (const [nickname, owner, meaning] of meanings) {
    const request = text.startsWith(owner) ? text.slice(owner.length).replace(/^(?:선수)?의?(?:별명)?/u, "") : text;
    if (!request.startsWith(nickname)) continue;
    const suffix = request.slice(nickname.length);
    if (/^(?:이란|란|(?:이|가|은|는|의)?(?:뭐(?:야|예요|에요|지|임)|(?:무슨|어떤)?(?:뜻|의미)(?:이야|야|이죠|인가요|이에요|이니|이지|임|인지)?(?:을?알려줘|를?알려주세요|설명해줘)?))$/u.test(suffix)) return meaning;
  }
  return null;
}

// A closed evidence pattern: the explainer follows the label immediately.
// Do not infer species, fictional universe or other attributes of the namesake.
export function resemblanceReply(question: string, passage: string): string | null {
  for (const match of passage.matchAll(/(?:^|[.!?。]\s+)별명은 ([가-힣A-Za-z]{2,12})\.\s+닮았다고 해서 붙여졌(?:다|는데)/gu)) {
    const label = match[1];
    const compact = question.normalize("NFKC").replace(/[\s“”‘’'"「」?!？]/gu, "");
    const request = compact.slice(compact.lastIndexOf("왜") + 1);
    if (!compact.includes("왜") || !request.startsWith(label)) continue;
    if (/^(?:이?야|이?라고(?:불러|불려|부르나요|불리나요))$/u.test(request.slice(label.length))) {
      return `‘${label}’라는 별명은 닮았다는 이유로 붙었습니다.`;
    }
  }
  return null;
}
