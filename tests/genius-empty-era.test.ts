import assert from "node:assert/strict";
import test from "node:test";
import { individualRank } from "../src/lib/baseball-qa/stats/player-leaderboard";
import { OPERATION_DATA_ANSWER } from "../src/lib/baseball-qa/stats/question-operation";
import { FULL_ENTRY_PITCHER_IDS } from "../src/lib/stats/full-entry-roster";

const updatedAt = "2026-09-15T01:00:00Z";
const teams = ["SSG", "두산"].map(canonical => ({ canonical, shorts: [canonical], nicks: [] }));
const rows = FULL_ENTRY_PITCHER_IDS.map((id, i) => ({
  kbo_id: id, player_key: id, name: `선수${i}`, team: i < 2 ? "SSG" : "두산",
  updated_at: updatedAt, games: 30, era: "2.70", qualifiedRate: i === 2 ? 1 : 0,
}));
function rank(data: typeof rows, at = updatedAt) {
  return individualRank("SSG 투수 평균자책점 순위", Date.parse(updatedAt), teams, null,
    async () => ({ rows: data, updatedAt: at }));
}

test("구단 규정이닝 충족자 없음과 자료 확인 실패를 구분한다", async () => {
  const empty = await rank(rows);
  assert.match(empty?.answer ?? "", /SSG.*규정이닝.*없습니다/);
  assert.equal(empty?.source, "kbo_structured");
  const winner = await rank([{ ...rows[0], qualifiedRate: 1 }, ...rows.slice(1)]);
  assert.match(winner?.answer ?? "", /1위.*선수0.*2\.70/);
  for (const invalid of [[], rows.slice(1), rows.slice(2), [rows[1], ...rows.slice(1)],
    [{ ...rows[0], qualifiedRate: -1 }, ...rows.slice(1)], rows.map(r => ({ ...r, qualifiedRate: 0 }))]) {
    assert.equal((await rank(invalid))?.answer, OPERATION_DATA_ANSWER);
  }
  assert.equal((await rank(rows, "2026-09-10T01:00:00Z"))?.answer, OPERATION_DATA_ANSWER);
});
