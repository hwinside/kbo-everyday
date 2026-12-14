import affiliations from "../../constants/player-affiliations.json";
import { TEAMS } from "../../constants/teams";
import type { PlayerRef } from "../pipeline";
import { PROVENANCE_LABELS, resolveAllowedSource } from "../genius-reply-provenance";

// 정식 명칭을 약칭보다 먼저 소비한다. 질문의 구단은 기록 선택이 아니라 방향 대조에만 사용한다.
const aliases = TEAMS.flatMap(({ name, shortName }) =>
  [name.replace(/\s/g, ""), shortName, name.split(" ")[1]].map(alias => ({ alias, shortName })),
).sort((a, b) => b.alias.length - a.alias.length);

function takeTeam(text: string) {
  const team = aliases.find(({ alias }) => text.startsWith(alias));
  return team && { name: team.shortName, rest: text.slice(team.alias.length) };
}

const current = /^(?:지금|현재|이제|요즘)?(?:소속(?:팀)?|이적한팀|어느팀|무슨팀|어디팀|어디소속|어느구단)(?:이|은|는)?(?:어디|어디야|어디예요|어디인가요|야|지|니|예요|인가요|맞아|알려줘)?$/u;
const move = /^(?:입단|합류|이적|이동|트레이드|계약)(?:(?:했|됐|되었)(?:어|나요|어요|니|나|죠|습니까|지|냐)|(?:한|된)(?:거야|거맞아|건가요|거지|게맞아)|맞(?:아|나요|죠|습니까)|여부|사실(?:이야|인가요)?|시점|날짜|언제(?:야|예요|인가요)?)?$/u;
const went = /^(?:갔|옮겼)(?:어|나요|어요|니|나|죠|습니까|지|냐)$/u;
const method = /^(?:FA|트레이드)로/u;

function parseMove(text: string) {
  if (current.test(text)) return { current: true };
  let rest = text.replace(/^(?:언제|이번에|최근에?)/u, "").replace(method, "");
  const first = takeTeam(rest);
  const origin = first?.rest.startsWith("에서") ? first : undefined;
  if (origin) rest = origin.rest.slice(2).replace(method, "");
  const dest = takeTeam(rest);
  if (dest) rest = dest.rest.replace(/^(?:으로|로|에|와|과|이랑|랑)/u, "");
  const where = /^(?:어디로|어느팀으로|어느구단으로)/u;
  const asksWhere = where.test(rest);
  const action = rest.replace(where, "").replace(/^언제/u, "").replace(method, "");
  // 구단 없는 '언제 입단'은 최초 지명 경로에 남긴다. 단순 계약·갔어도 이동으로 추정하지 않는다.
  if (!dest && !origin && !asksWhere && !/^(?:이적|트레이드|이동|합류)/u.test(action)) return null;
  if (!move.test(action) && !went.test(action)) return null;
  return { current: false, from: origin?.name, to: dest?.name, method: /FA|트레이드|계약/u.test(text) };
}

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
  const rest = text.slice(player.name.length).toUpperCase();
  // '이적'의 첫 글자를 조사로 잘라내지 않는다.
  const intent = parseMove(rest) ?? (/^[은는이가]/u.test(rest) ? parseMove(rest.slice(1)) : null);
  if (!intent) return null;
  const wrong = (intent.from && intent.from !== from) || (intent.to && intent.to !== to);
  const prefix = wrong ? "질문하신 이동 방향은 이번 발표와 다릅니다. "
    : intent.current ? `현재 소속은 ${to}입니다. ` : "";
  const limit = intent.method ? " 이적 방식이나 계약 내용은 이 기록만으로 단정할 수 없습니다." : "";
  return {
    answer: `${prefix}${player.name} 선수는 ${from}에서 ${to} 구단으로 이적했습니다. 구단 발표일은 ${row.announcedAt}입니다.${limit}\n\n📄 출처: ${source.label}`,
    sourceUrl: row.sourceUrl,
  };
}
