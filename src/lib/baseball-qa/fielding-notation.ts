const positions = ['', '투수', '포수', '1루수', '2루수', '3루수', '유격수', '좌익수', '중견수', '우익수'] as const;

// Match the complete request: never interpret a substring of a score, date or stat query.
const definition = /^(?:야구에서\s*)?([1-9])\s*-\s*([1-9])\s*-\s*([1-9])\s*(병살타|병살)?\s*(?:(?:이|가|은|는|을|를)?\s*(?:뭐야|뭔데|뭔가요|무엇인가요|(?:무슨\s*)?뜻(?:이야|인가요|이니|을?\s*알려\s*줘)?|알려\s*줘)|이?란)\s*[?？.!]?$/u;

export function fieldingNotationDefinition(question: string): string | null {
  const match = definition.exec(question.trim());
  if (!match) return null;
  const order = match.slice(1, 4).map(digit => positions[Number(digit)]).join(' → ');
  return `${order} 순서로 공이 이어졌다는 수비 기록 표기입니다.` +
    (match[4] ? ' 병살타에서는 이 수비로 두 명이 아웃됩니다.' : ' 숫자는 각 수비수의 포지션을 나타냅니다.');
}
