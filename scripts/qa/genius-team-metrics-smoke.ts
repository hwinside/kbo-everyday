/** Reviewer-run: #1646 operating question plus synthetic boundary fixtures. */
import assert from "node:assert/strict";
import { isBaseballGeniusToneCompliant } from "../../src/lib/baseball-qa/tone";
import { answerQuestion, teamIdOfCanonical, type QaDeps } from "../../src/lib/baseball-qa/pipeline";
import { composeTeamRecordProvenance, resolveTeamRecordIntent, type TeamRecordsPayload, type StandingsRow } from "../../src/lib/baseball-qa/stats/team-record";
const now = Date.parse("2026-11-18T02:30:00Z");
const teamId = teamIdOfCanonical("LG")!;
const row: StandingsRow = { teamId, teamName: "LG", wins: 78, losses: 61, draws: 5, games: 144, winRate: .561, gamesBehind: 0, ranking: 1 };
async function ask(question: string, rows = [row], metadata: { season?: number; fetchedAt?: string } = { season: 2026, fetchedAt: "2026-11-18T02:25:00Z" }, records?: TeamRecordsPayload) {
  let calls = 0; const logs: string[] = []; const loggedAnswers: string[] = [];
  const deps = {
    loadGlossary: async () => [], loadPlayers: async () => [],
    getCache: async () => null, setCache: async () => {},
    reserveDaily: async () => ({ allowed: true, remaining: 9 }),
    log: async (r: { matchPath: string; answer: string }) => { logs.push(r.matchPath); loggedAnswers.push(r.answer); },
    now: () => now,
    callLlm: async () => { throw new Error("unexpected LLM"); },
    searchRag: async () => [],
    fetchTeamRecord: {
      fetchStandings: async () => { calls++; return { rows, ...metadata }; },
      fetchTeamRecords: async () => records ?? ({ season: 2026, batting: [], pitching: [] }),
    },
  } as unknown as QaDeps;
  const result = await answerQuestion("qa-team-metrics", question, deps);
  if (result.source === "kbo_structured") assert.ok(isBaseballGeniusToneCompliant(result.answer), "structured result must retain formal tone");
  assert.equal(loggedAnswers.at(-1), result.answer, "stored answer must include the same provenance");
  return { result, calls, logs };
}
async function main() {
  const clubs = Array.from({ length: 10 }, (_, i) => ({ teamId: i + 1, slug: `club-${i}` }));
  const batting = clubs.map((club, i) => ({ ...club, hr: [12, 15, 12, 13, 1, 0, 4, 8, 6, 7][i] }));
  const pitching = clubs.map((club, i) => ({ ...club, era: ["4.11", "3.00", "5.70", "5.16", "6.00", "4.99", "5.80", "6.12", "4.76", "7.00"][i] }));
  const data = { batting: batting.map((r,i) => ({...r, avg: (0.2 + i/100).toFixed(3), sb:i+1})),
    pitching: pitching.map((r,i) => ({...r, whip:1 + i/10, so:100+i})), season: 2026, fetchedAt: new Date(now - 1000).toISOString() };
  const rank = async (q: string, records: TeamRecordsPayload = data) =>
    (await ask(q, [row, { ...row, teamId: teamIdOfCanonical("SSG")!, teamName: "SSG", ranking: 6 }], undefined, records)).result;
  const hold = async (q: string, records = data as TeamRecordsPayload) => {
    const result = await rank(q, records);
    assert.ok(["history_hold", "scope_guide", "stat_clarify"].includes(result.source), `${q}: ${result.source} ${result.answer}`);
    assert.doesNotMatch(result.answer, /\d+위|앱 순위표|앱 팀기록/, q);
  };
  const qualified = async (q: string, label?: string) => {
    const result = await rank(q);
    assert.equal(result.source, "kbo_structured", `${q}: ${result.answer}`);
    assert.match(result.answer, /^2026 시즌 전체 기준,? .*10개 구단 중 .*위.*특정 기간·상황이나 다른 기록/s, q);
    if (label) assert.ok(result.answer.includes(label), `${q}: ${result.answer}`);
  };
  for (const [q, label] of [
    ["LG 팀 홈런 순위 말해줘", "공동 3위"], ["SSG 팀 타율 몇 위일까", "7위"],
    ["삼성 팀 WHIP 순위 보여줘", "8위"], ["한화 팀 탈삼진 몇 위지?", "2위"],
    ["10개 구단 중 두산 팀 타율 몇 위야", "9위"], ["KT 팀 도루 순위 부탁드려요", "8위"],
    ["키움 팀 평균자책점 몇 위인지 궁금하네", "10위"], ["KIA 팀 타율 순위 아시나요", "5위"],
    ["NC 팀 홈런 순위 좀 찾아봐", "9위"], ["롯데 팀 WHIP 순위 정리해줄래", "7위"],
  ]) await qualified(q,label);
  for (const q of ["LG 작년 팀 홈런 순위", "SSG 2024년 팀 방어율 몇 위", "롯데 작년 순위", "NC 내년 팀 도루 순위"]) await hold(q);
  assert.match((await rank("롯데 작년 순위")).answer, /지난 시즌 팀 순위/);
  for (const scope of ["지난달", "5월", "홈에서", "원정", "불펜", "선발", "좌완 상대", "후반기", "주말", "야간", "득점권", "만루", "최근 10경기", "개막 이후 3주", "1회부터", "낯선조건"]) {
    for (const q of [`LG ${scope} 팀 홈런 순위`, `SSG ${scope} 팀 평균자책점 몇 위`]) {
      const result = await rank(q);
      if (result.source === "kbo_structured") await qualified(q);
      else await hold(q);
    }
  }
  for (const metric of ["피홈런", "피안타", "득점권 타율", "홈런 허용", "도루 저지율", "피타율", "만루홈런", "홈런당 타수", "장타성 안타"]) {
    await hold(`SSG 팀 ${metric} 순위`);
    await hold(`LG 팀 ${metric} 몇 등`);
  }
  for (const metric of ["실책", "볼넷", "출루율", "장타율", "실점", "다승", "승률", "홀드", "순장타율", "수비율", "최소 실점", "희생번트", "알수없는지표"]) {
    for (const q of [`SSG 팀 ${metric} 순위`, `LG 팀 ${metric} 몇 등`]) {
      const result = await rank(q);
      assert.match(result.answer, /2026 KBO 리그 순위는 (?:6|1)위입니다/, q);
      assert.match(result.answer, /다른 기록이나 조건/, q);
      assert.doesNotMatch(result.answer, /10개 구단 중/, q);
    }
  }
  const allStandings = clubs.map(c => ({ ...row, teamId: c.teamId, ranking: c.teamId }));
  for (const q of ["한화 순위 몇 위야", "한화이글스 몇위인가여", "안녕 기아 몇위야", "두산 요즘 몇 위임?", "NC 최종 순위", "한화 승리 순위"]) {
    const { result } = await ask(q, allStandings);
    assert.match(result.answer, /2026 KBO 리그 순위는 \d+위입니다/, `${q}: ${result.answer}`);
  }
  for (const [q, fields] of [["한화 승률이랑 순위", ["승률", "561"]], ["삼성 게임차랑 순위", ["게임차", "0.0"]],
    ["KIA 몇 승 몇 패 몇 위야", ["78", "61"]]] as const) {
    const { result } = await ask(q, allStandings);
    for (const value of ["KBO 리그 순위", ...fields]) assert.ok(result.answer.includes(value), `${q}: ${result.answer}`);
  }
  for (const q of ["LG 홈런 몇위임", "LG 팀 홈런 몇 위에요", "LG 팀 홈런 리그에서 몇 위야"]) {
    assert.match((await rank(q)).answer, /공동 3위/, q);
  }
  assert.match((await rank("라이온즈 도루 순위 몇 위야", { ...data, batting: batting.map(r => ({...r, sb: r.teamId})) })).answer, /삼성 팀 도루.*3위/);
  await hold("LG 팀 홈런 순위와 승률");
  await hold("LG 리그 순위와 팀 홈런 순위");
  await hold("SSG 올해 승수와 팀 방어율 몇 위");
  await qualified("LG 불펜 팀 평균자책점 몇 위");
  await qualified("LG 지난달 팀 홈런 순위");
  for (const club of ["LG", "두산", "KT", "SSG", "NC", "KIA", "롯데", "삼성", "한화", "키움"]) {
    const answer = await rank(`${club} 팀 방어율 몇 등이야`);
    assert.match(answer.answer, /팀 평균자책점은 10개 구단 중 \d+위/, club);
    await qualified(`${club} 홈에서 팀 방어율 몇 등이야`);
    await hold(`${club} 팀 피홈런 순위`);
  }
  const pairFallback = await ask("LG와 두산 팀 실책 순위", allStandings);
  assert.match(pairFallback.result.answer, /KBO 리그 순위.*다른 기록이나 조건/s);
  assert.match((await rank("LG 팀 피홈런 순위")).answer, /그 조건의 팀 순위/);
  await hold("LG 팀 타율 순위", { ...data, batting: batting.map((r,i) => ({ ...r, avg:i === 9 ? 1.01 : 0.25 })) });
  assert.match((await rank("SSG 팀 방어율 몇 등이야")).answer, /5위\(5.16\)/);
  assert.match((await rank("LG 오늘 기준 팀 홈런 몇 위야?")).answer, /공동 3위/);
  assert.match((await rank("LG 지금 몇 위")).answer, /LG의 2026 KBO 리그 순위는 1위/);
  assert.match((await rank("LG 팀 WHIP 순위", { ...data, pitching: pitching.map((r,i) => ({ ...r, whip: 1+i/10 })) })).answer, /중 1위\(1\)/);
  assert.match((await rank("SSG 팀 평균자책점 순위", { ...data, fetchedAt:new Date(now-3600000).toISOString() })).answer, /5위\(5.16\)/);
  for (const [q, expected] of [["LG 홈런 몇 위", "LG 팀 홈런은 10개 구단 중 공동 3위(12개)입니다."],
    ["SSG 팀 평균자책점 순위", "SSG 팀 평균자책점은 10개 구단 중 5위(5.16)입니다."]]) {
    const result = await rank(q);
    assert.ok(result.answer.startsWith(expected), result.answer);
    assert.ok(result.answer.includes("앱 팀기록") && !result.answer.includes("앱 순위표"));
  }
  assert.equal((await ask("LG 홈런 몇 위", [], undefined, data)).calls, 0, "independent of standings");
  assert.match((await rank("LG 순위와 팀 홈런 수")).answer, /LG의 2026 KBO 리그 순위는 1위입니다.\nLG 팀 홈런은 12입니다/);
  assert.match((await rank("LG 팀 홈런 순위와 팀 평균자책점 순위")).answer, /공동 3위.*\nLG 팀 평균자책점은 10개 구단 중 2위/);
  assert.equal((await rank("SSG 팀 평균자책점 순위", { ...data, pitching: pitching.slice(0, 9) })).source, "history_hold");
  for (const bad of [batting.slice(1), [...batting.slice(0, 9), batting[0]],
    ...[null, "", -1, 1.3, "NaN", false].map(hr => [...batting.slice(0, 9), { ...batting[9], hr }])]) {
    assert.equal((await rank("LG 홈런 몇 위", { ...data, batting: bad })).source, "history_hold");
  }
  for (const overrides of [{ season: 2025 }, { fetchedAt: undefined }, { fetchedAt: new Date(now - 3600001).toISOString() }, { fetchedAt: new Date(now + 1).toISOString() }]) {
    assert.equal((await rank("SSG 팀 평균자책점 순위", { ...data, ...overrides })).source, "history_hold");
  }
  assert.match((await rank("LG 순위")).answer, /LG의 2026 KBO 리그 순위는 1위/);
  assert.match((await rank("LG 팀 홈런 수")).answer, /LG 팀 홈런은 12입니다/);
  for (const q of ["LG 올해 몇 승 몇 패야?", "LG 몇 패 몇 승이야?", "LG 승리 수와 패배 수 알려줘"]) {
    const { result, calls, logs } = await ask(q);
    console.log(JSON.stringify({ question: q, answer: result.answer, source: result.source }));
    assert.equal(result.source, "kbo_structured", q);
    assert.ok(result.answer.includes("승은 78"), q);
    assert.ok(result.answer.includes("패는 61"), q);
    assert.ok(result.answer.includes("앱 순위표 · 2026 시즌 · 응답 시각 2026-11-18 11:25 KST"), q);
    assert.ok(result.answer.includes("실제 수집·경기 반영 완료 시각을 뜻하지는 않습니다."), q);
    assert.ok(!result.answer.includes("11:30"), "must not replace response timestamp with the injected clock");
    assert.equal(result.answer.match(/응답 시각/g)?.length, 1);
    assert.equal(calls, 1); assert.deepEqual(logs, ["kbo_structured"]);
  }
  for (const [q, metrics] of [
    ["LG 몇 승", ["wins"]], ["LG 몇 패", ["losses"]],
    ["LG 승률", ["winRate"]], ["LG 무승부", ["draws"]],
    ["LG 승패", ["record"]], ["LG 탈삼진", ["so"]],
    ["LG 타율과 OPS", ["avg", "ops"]],
    ["LG 몇 승 몇 승 몇 패", ["wins", "losses"]],
  ] as const) {
    const intent = resolveTeamRecordIntent(q); assert.equal(intent.kind, "query", q);
    if (intent.kind === "query") assert.deepEqual(intent.metrics, metrics, q);
  }
  assert.equal((await ask("LG 2026년 몇 승 몇 패")).result.source, "kbo_structured");
  assert.equal((await ask("LG 몇 승")).result.answer.split("\n\n")[0], "LG 승은 78입니다.");
  assert.equal((await ask("LG 몇 패")).result.answer.split("\n\n")[0], "LG 패는 61입니다.");
  const missing = await ask("LG 몇 승 몇 패", [{ ...row, losses: undefined } as unknown as StandingsRow]);
  assert.ok(missing.result.answer.includes("승은 78"));
  assert.ok(missing.result.answer.includes("패 자료는 확인하지 못했습니다"));
  assert.ok(!missing.result.answer.includes("undefined"));
  const nullValue = await ask("LG 몇 승 몇 패", [{ ...row, losses: null } as unknown as StandingsRow]);
  assert.ok(nullValue.result.answer.includes("패 자료는 확인하지 못했습니다"));
  assert.equal((await ask("LG 몇 승 몇 패", [])).result.source, "history_hold");
  assert.equal((await ask("삼성 몇 승 몇 패", [{ ...row, teamId: teamIdOfCanonical("삼성")! }])).result.answer.split("\n\n")[0], "삼성 승은 78입니다.\n삼성 패는 61입니다.");
  for (const q of ["LG 2025년 몇 승 몇 패", "LG 2025년 몇 승", "LG 작년 몇 승 몇 패", "LG 2025년과 2026년 몇 승 몇 패", "LG와 두산 몇 승 몇 패", "LG와 두산 상대전적 알려줘"]) {
    const { result } = await ask(q);
    assert.notEqual(result.source, "kbo_structured", q);
    assert.ok(!result.answer.includes("78"), q);
  }
  const absent = (await ask("LG 몇 승 몇 패", [row], {})).result.answer;
  assert.ok(absent.includes("시즌 미확인 · 응답 시각 미확인"));
  assert.ok(!absent.includes("11:30"));
  const badDate = (await ask("LG 몇 승", [row], { season: 2026, fetchedAt: "not-a-date" })).result.answer;
  assert.ok(badDate.includes("응답 시각 미확인"));
  assert.ok(!badDate.includes("Invalid Date"));
  const pair = await ask("LG와 두산 순위", [row, { ...row, teamId: teamIdOfCanonical("두산")!, teamName: "두산", ranking: 2 }]);
  assert.equal(pair.result.source, "kbo_structured");
  assert.ok(pair.result.answer.includes("앱 순위표 · 2026 시즌 · 응답 시각 2026-11-18 11:25 KST"));
  const standings = { rows: [row], season: 2026, fetchedAt: "2026-11-18T02:25:00Z" };
  const records = { season: 2025, fetchedAt: "2026-11-17T23:59:00Z" };
  const mixed = composeTeamRecordProvenance(["wins", "hr", "era"], standings, records);
  assert.equal(mixed.match(/응답 시각/g)?.length, 2, "one line per actual endpoint, not metric");
  assert.ok(mixed.includes("앱 팀기록 · 2025 시즌 · 응답 시각 2026-11-18 08:59 KST"));
  assert.ok(mixed.includes("앱 순위표 · 2026 시즌 · 응답 시각 2026-11-18 11:25 KST"));
  assert.ok(!composeTeamRecordProvenance(["wins"], standings, records).includes("앱 팀기록"));
  assert.ok(!composeTeamRecordProvenance(["hr"], standings, records).includes("앱 순위표"));
  assert.equal(composeTeamRecordProvenance([], standings, records), "");
  assert.ok(!missing.result.answer.includes("앱 팀기록"));
  assert.ok(!(await ask("LG 몇 승", [])).result.answer.includes("응답 시각"));
  console.log("PASS team multi-metric pipeline, response provenance and boundaries");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
