import affiliations from "../../constants/player-affiliations.json";
import { TEAMS } from "../../constants/teams";
import { normalizeQuestion } from "../normalize";
import type { PlayerRef } from "../pipeline";
import { parseDraftLabel, renderDraftAnswer } from "./draft";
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
const went = /^(?:갔|왔|옮겼)(?:어|나요|어요|니|나|죠|습니까|지|냐)$/u;
const method = /^(?:FA|트레이드)로/u;
const history = /^(?:예전|이전|과거|옛날|작년|재작년|당시|전에|(?:19|20)\d{2}년)에?/u;

function parseMove(text: string) {
  if (current.test(text)) return { current: true };
  let past = false;
  const consumeHistory = (part: string) => part.replace(history, () => {
    past = true;
    return "";
  });
  let rest = consumeHistory(text.replace(/^(?:언제|이번에|최근에?)/u, "")).replace(method, "");
  const first = takeTeam(rest);
  const origin = first?.rest.startsWith("에서") ? first : undefined;
  if (origin) rest = consumeHistory(origin.rest.slice(2)).replace(method, "");
  const dest = takeTeam(rest);
  if (dest) rest = dest.rest.replace(/^(?:으로|로|에|와|과|이랑|랑)/u, "");
  const where = /^(?:어디로|어느팀으로|어느구단으로)/u;
  const asksWhere = where.test(rest);
  const action = consumeHistory(rest.replace(where, "")).replace(/^언제/u, "").replace(method, "");
  // 구단 없는 '언제 입단'은 최초 지명 경로에 남긴다. 단순 계약·갔어도 이동으로 추정하지 않는다.
  if (!dest && !origin && !asksWhere && !/^(?:이적|트레이드|이동|합류)/u.test(action)) return null;
  if (action.startsWith("왔") && !dest) return null;
  if (!move.test(action) && !went.test(action)) return null;
  return { current: false, from: origin?.name, to: dest?.name, past,
    entry: action.startsWith("입단"), transfer: action.startsWith("이적"),
    method: /FA|트레이드|계약/u.test(text) };
}

function verifiedMove(player: PlayerRef, nowMs: number) {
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

  return { row, source, from, to };
}

// Resolve the requested field before consulting the player's available data.
// A date of announcement is neither a contract date nor a registration date.
type Field = "firstClub" | "announcement" | "tradeNotice" | "destination" | "roster";
const concepts: Record<string, string[]> = {
  first: ["최초", "처음", "첫", "신인때"], pro: ["프로"], club: ["소속팀", "소속구단", "구단", "팀"],
  move: ["이적"], trade: ["트레이드"], notice: ["발표", "소식", "알려졌"], official: ["공식"],
  time: ["날짜", "일자", "시점", "일"], when: ["언제"], published: ["났", "나왔", "됐", "되었"],
  where: ["어디", "어느팀", "어느구단"], change: ["옮겼", "갔", "바꿨"],
  now: ["지금", "현재", "요즘"], play: ["뛰어"], location: ["에서", "서"], direction: ["으로", "로"],
};
const lexicon = Object.entries(concepts).flatMap(([role, words]) => words.map(word => ({ role, word })))
  .sort((a, b) => b.word.length - a.word.length);

// Strip only grammatical residue after lexical analysis. Never consume an
// unknown noun or a future/conditional predicate as an interrogative ending.
const questionEnd = /^(?:였|이었|인|이)?(?:어|나|지|니|냐|죠|야|예|가|대|데|습니까)?요?$/u;
function requestedField(subject: string): Field | null {
  let rest = subject.replace(/^(?:선수)?(?:은|는|가|의|이(?!적))?/u, "");
  const roles = new Set<string>();
  while (rest) {
    const token = lexicon.find(({ word }) => rest.startsWith(word));
    if (!token) break;
    if (roles.has(token.role)) return null;
    roles.add(token.role);
    rest = rest.slice(token.word.length).replace(/^(?:은|는|이(?!적|었)|가|의|을|를)/u, "");
  }
  if (!questionEnd.test(normalizeQuestion(`@${rest}`).slice(1))) return null;
  if (roles.delete("when")) roles.add("time");
  const trade = roles.delete("trade");
  if (trade) roles.add("move");
  const exactly = (...keys: string[]) => keys.length === roles.size && keys.every(k => roles.has(k));
  if (roles.has("notice")) {
    roles.delete("official");
    roles.delete("published");
    return exactly("move", "notice", "time") ? (trade ? "tradeNotice" : "announcement") : null;
  }
  if (roles.has("first")) {
    roles.delete("pro");
    roles.delete("where");
    return exactly("first", "club") ? "firstClub" : null;
  }
  if (exactly("now", "where", "location", "play")) return "roster";
  if (roles.has("where")) {
    roles.delete("direction");
    roles.delete("club");
  }
  return exactly("where", "change") || exactly("club", "change") ? "destination" : null;
}

export function transferFact(question: string, player: PlayerRef, nowMs: number) {
  const text = question.replace(/\s+/gu, "").replace(/[?.!？]+$/u, "");
  const subject = player.name.replace(/\s+/gu, "");
  if (!subject || !text.startsWith(subject)) return null;
  const rest = text.slice(subject.length).toUpperCase();
  // '이적'의 첫 글자를 조사로 잘라내지 않는다.
  const field = requestedField(rest);
  if (field === "firstClub") {
    const draft = parseDraftLabel(player.draft, new Date(nowMs));
    return draft ? { answer: renderDraftAnswer(player.name, draft), sourceUrl: undefined } : null;
  }
  const verified = verifiedMove(player, nowMs);
  if (!verified) return null;
  const { from, to } = verified;
  if (field) return describeMove(player, verified, field === "roster" ? `현재 소속은 ${to}입니다. ` : "",
    field === "tradeNotice" ? " 이적 방식은 이 기록만으로 단정할 수 없습니다." : "");
  const intent = parseMove(rest) ?? (/^[은는이가]/u.test(rest) ? parseMove(rest.slice(1)) : null);
  if (!intent) return null;
  // 지명 당시 구단명은 기존 렌더러가 그대로 표시한다. 연고 구단 대조에만 옛 이름을 쓴다.
  if (intent.entry && intent.to && !intent.from && !intent.method && !/이번에|최근/u.test(rest)) {
    const draft = parseDraftLabel(player.draft, new Date(nowMs));
    const draftTeam = draft?.team === "넥센" ? "키움" : draft?.team;
    if (intent.to === draftTeam) return null;
  }
  // 한 건의 발표는 다른 시기의 이동을 반증하지 않는다.
  const reversed = !intent.past && intent.to === from &&
    (intent.from ? intent.from === to : intent.transfer);
  const uncertain = intent.past || (intent.from && intent.from !== from) || (intent.to && intent.to !== to);
  const prefix = reversed ? "질문하신 이동 방향은 이번 발표와 다릅니다. "
    : uncertain ? "질문하신 이동은 이 발표만으로 확인할 수 없습니다. "
    : intent.current ? `현재 소속은 ${to}입니다. ` : "";
  const limit = intent.method ? " 이적 방식이나 계약 내용은 이 기록만으로 단정할 수 없습니다." : "";
  return describeMove(player, verified, prefix, limit);
}

// Only after the existing reason gate and document paths have yielded.
export function transferReasonHold(player: PlayerRef, nowMs: number, askedTeam: string | null, kind: "move" | "departure" | "method" | "other") {
  const verified = verifiedMove(player, nowMs);
  if (!verified) return null;
  const { row, from, to, source } = verified;
  if (kind === "other") return { answer: "질문하신 결정의 사실관계와 이유는 현재 소속이나 이적 기록만으로 확인할 수 없어요. 해당 시점의 구단 발표와 선수 본인 인터뷰를 확인해 주세요.", sourceUrl: undefined };
  const limitation = kind === "method" ? "이적 방식이나 계약 여부, 그 이유" : "이적 이유";
  const scope = askedTeam && askedTeam !== (kind === "departure" ? from : to) ? "질문하신 이동은 이 기록으로 확인할 수 없어요. " : "";
  return {
    answer: `${scope}확인된 이적은 ${player.name} 선수의 ${from} → ${to} 이동입니다. 구단 발표일은 ${row.announcedAt}입니다. 이 기록만으로는 ${limitation}를 확인할 수 없어요.\n\n📄 출처: ${source.label}`,
    sourceUrl: row.sourceUrl,
    transferTarget: `${row.name}, ${from} → ${to}`,
  };
}

function describeMove(player: PlayerRef, verified: NonNullable<ReturnType<typeof verifiedMove>>, prefix: string, limit: string) {
  const { row, source, from, to } = verified;
  return {
    answer: `${prefix}${player.name} 선수는 ${from}에서 ${to} 구단으로 이적했습니다. 구단 발표일은 ${row.announcedAt}입니다.${limit}\n\n📄 출처: ${source.label}`,
    sourceUrl: row.sourceUrl,
  };
}
