import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyPlayerAffiliations } from '../scripts/lib/player-affiliations.mjs';
const player = { kboId: '62404', name: '구자욱', teamId: 8, team: '삼성', backNo: '5', birthDate: '1993-02-12' };
const event = { kboId: '62404', name: '구자욱', fromTeamId: 8, toTeamId: 4, effectiveDate: '2026-12-03', announcedAt: '2026-12-03', backNo: '-', sourceUrl: 'https://www.ssglanders.com/media/news/detail?idx=19964' };
test('announced move changes only current affiliation, without mutating input or historical stats', () => {
  const input = [structuredClone(player)];
  const actual = applyPlayerAffiliations(input, [event], '2026-12-05');
  assert.deepEqual(actual, [{ ...player, teamId: 4, team: 'SSG', backNo: '-' }]);
  assert.deepEqual(input, [player]);
  assert.deepEqual(applyPlayerAffiliations(actual, [event], '2026-12-05'), actual);
});
test('future effective date is not applied early', () => {
  assert.deepEqual(applyPlayerAffiliations([player], [event], '2026-12-02'), [player]);
});
test('multiple transfers select latest effective move, including stale season source', () => {
  const later = { ...event, fromTeamId: 4, toTeamId: 1, effectiveDate: '2027-01-10', announcedAt: '2027-01-10' };
  assert.equal(applyPlayerAffiliations([player], [later, event], '2027-01-10')[0].team, 'LG');
  assert.equal(applyPlayerAffiliations([player], [later, event], '2027-01-09')[0].team, 'SSG');
});
test('ambiguous identity, malformed dates, sources and conflicting moves fail closed', () => {
  for (const patch of [{ name: '동명이인' }, { kboId: 'missing' }, { effectiveDate: '2026-02-30' }, { sourceUrl: 'http://example.com' }, { toTeamId: 99 }, { backNo: '' }]) {
    assert.throws(() => applyPlayerAffiliations([player], [{ ...event, ...patch }], '2026-12-05'));
  }
  assert.throws(() => applyPlayerAffiliations([player], [event, event], '2026-12-05'));
  assert.throws(() => applyPlayerAffiliations([{ ...player, teamId: 7 }], [event], '2026-12-05'));
  assert.throws(() => applyPlayerAffiliations([player], [event, { ...event, effectiveDate: '2027-01-10' }], '2027-01-10'));
});
test('checked-in roster agrees with official events; unrelated players preserved', () => {
  const roster = JSON.parse(fs.readFileSync(new URL('../src/lib/constants/players-roster.json', import.meta.url)));
  const events = JSON.parse(fs.readFileSync(new URL('../src/lib/constants/player-affiliations.json', import.meta.url)));
  assert.deepEqual(applyPlayerAffiliations(roster, events, '2026-12-05'), roster);
  const unrelated = { ...player, kboId: 'another', name: '다른선수' };
  assert.deepEqual(applyPlayerAffiliations([player, unrelated], [event], '2026-12-05')[1], unrelated);
});

test('new-team collected number survives the announcement placeholder', () => {
  const collected = { ...player, teamId: 4, team: 'SSG', backNo: '23' };
  assert.deepEqual(applyPlayerAffiliations([collected], [event], '2027-04-01'), [collected]);
});
