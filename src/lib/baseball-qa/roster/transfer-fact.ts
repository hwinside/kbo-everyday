import affiliations from "../../constants/player-affiliations.json";
import { TEAMS } from "../../constants/teams";
import type { PlayerRef } from "../pipeline";
import { PROVENANCE_LABELS, resolveAllowedSource } from "../genius-reply-provenance";

// 질문 전체가 한 선수의 목적지·이동 사실/시점일 때만. 방식, 동기, 신인 지명은 별개다.
const move = /^(?:입단|합류|이적)(?:했(?:어|나요|어요|니|나|죠|습니까)|한(?:거야|건가요)|여부|사실(?:이야|인가요)?|시점|날짜|언제(?:야|예요|인가요)?)?$/u;
const went = /^갔(?:어|나요|어요|니|나|죠|습니까)$/u;

export function transferFact(question: string, player: PlayerRef, nowMs: number) {
  const rows = affiliations.filter(row => row.kboId === player.kboId && row.name === player.name);
  if (rows.length !== 1) return null;
  const row = rows[0];
  const from = TEAMS.find(team => team.id === row.fromTeamId)?.shortName;
  const to = TEAMS.find(team => team.id === row.toTeamId)?.shortName;
  if (!from || !to || from === to || player.team !== to) return null;
  const source = resolveAllowedSource(row.sourceUrl);
  if (!source || (source.label !== PROVENANCE_LABELS.heroes && source.label !== PROVENANCE_LABELS.landers)) return null;
  const today = new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
  if (row.announcedAt > today || row.effectiveDate > today) return null;

  const text = question.replace(/\s+/gu, "").replace(/[?.!？]+$/u, "");
  if (!text.startsWith(player.name)) return null;
  const rest = text.slice(player.name.length).replace(/^[은는이가]/u, "");
  const destination = rest.replace(/^언제/u, "");
  if (!destination.toUpperCase().startsWith(to.toUpperCase())) return null;
  const action = destination.slice(to.length).replace(/^(?:으로|로|에)/u, "").replace(/^언제/u, "");
  if (!move.test(action) && !went.test(action)) return null;

  // 발표일은 등록일이나 첫 출전일이 아니다. 원장에 없는 계약 유형·사유는 추론하지 않는다.
  return {
    answer: `${player.name} 선수는 ${from}에서 ${to} 구단으로 이적했습니다. 구단 발표일은 ${row.announcedAt}입니다.\n\n📄 출처: ${source.label}`,
    sourceUrl: row.sourceUrl,
  };
}
