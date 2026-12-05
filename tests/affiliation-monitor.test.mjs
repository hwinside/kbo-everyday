import test from 'node:test';
import assert from 'node:assert/strict';
import { collectSnapshot, compareSnapshot } from '../scripts/lib/affiliation-monitor.mjs';
import { KBO_TEAM_CODES } from '../scripts/lib/kbo-player-search.mjs';

const at = '2026-12-05T10:00:00Z';
const rows = (code, count = 5) => Array.from({ length: count }, (_, i) => ({
  kboId: String(10000 + KBO_TEAM_CODES.indexOf(code) * 100 + i),
  name: `선수${code}${i}`, teamCode: code, teamId: KBO_TEAM_CODES.indexOf(code) + 1,
}));
const snapshot = () => collectSnapshot(async code => rows(code), at);

test('complete ten-team snapshot: unchanged roster, no mutation', async () => {
  const current = await snapshot();
  const before = JSON.stringify(current);
  assert.equal(compareSnapshot(current, current.players).status, 'no_change');
  assert.equal(JSON.stringify(current), before);
});
test('team mismatch is evidence pending, never a verified move or inferred date', async () => {
  const current = await snapshot();
  const roster = structuredClone(current.players);
  roster[0].teamId = 8;
  const result = compareSnapshot(current, roster);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].status, 'needs_evidence');
  assert.equal(result.candidates[0].effectiveDate, null);
  assert.equal(roster[0].teamId, 8);
  const later = { ...current, observedAt: '2026-12-06T10:00:00Z' };
  assert.equal(compareSnapshot(later, roster).fingerprint, result.fingerprint);
});
test('name mismatch and unregistered IDs are identity holds, not name-only joins', async () => {
  const current = await snapshot();
  const roster = structuredClone(current.players);
  roster[0].name = '동명이인아님';
  roster.pop();
  assert.deepEqual(compareSnapshot(current, roster).candidates.map(p => p.status), ['identity_hold', 'identity_hold']);
});
test('missing player does not imply release', async () => {
  const current = await snapshot();
  assert.equal(compareSnapshot(current, [...current.players, { kboId: '99999', name: '미조회', teamId: 1 }]).status, 'no_change');
});
test('page 7 failure rejects the full scan; no partial snapshot returned', async () => {
  let calls = 0;
  await assert.rejects(collectSnapshot(async code => {
    calls++;
    if (code === 'LT') throw new Error('pager target missing for page 7');
    return rows(code);
  }, at), /pager target missing/);
  assert.equal(calls, 7);
});
test('empty team, wrong team and cross-team duplicate IDs reject', async () => {
  await assert.rejects(collectSnapshot(async () => [], at), /empty team/);
  await assert.rejects(collectSnapshot(async code => [{ ...rows(code)[0], teamId: 10 }], at), /invalid/);
  await assert.rejects(collectSnapshot(async code => [{ ...rows(code)[0], kboId: '10000' }], at), /duplicate/);
});
test('partial and corrupt baseline snapshots fail closed', async () => {
  const current = await snapshot();
  const partial = structuredClone(current);
  partial.players.pop();
  assert.throws(() => compareSnapshot(partial, current.players), /incomplete/);
  assert.throws(() => compareSnapshot(current, current.players, { schemaVersion: 1 }), /contract/);
});
test('count drop and non-monotonic observations fail closed', async () => {
  const previous = await snapshot();
  const current = await collectSnapshot(async code => rows(code, code === 'LG' ? 3 : 5), '2026-12-06T10:00:00Z');
  assert.throws(() => compareSnapshot(current, previous.players, previous), /count drop/);
  assert.throws(() => compareSnapshot(previous, previous.players, previous), /non-monotonic/);
});
test('ambiguous canonical IDs cannot be silently overwritten', async () => {
  const current = await snapshot();
  assert.throws(() => compareSnapshot(current, [...current.players, current.players[0]]), /ambiguous/);
});

test('real search aggregation rejects repeated pages, changing totals and truncated last page', async () => {
  const { validateTeamSearchPages } = await import('../scripts/lib/kbo-player-search.mjs');
  const players = rows('LG', 125);
  const pages = Array.from({ length: 7 }, (_, i) => ({ total: 125, players: players.slice(i * 20, i * 20 + 20) }));
  assert.equal(validateTeamSearchPages(pages, 'LG').length, 125);
  assert.throws(() => validateTeamSearchPages(pages.slice(0, 6), 'LG'), /page count/);
  const repeated = structuredClone(pages);
  repeated[5] = repeated[4];
  assert.throws(() => validateTeamSearchPages(repeated, 'LG'), /duplicate/);
  const changed = structuredClone(pages);
  changed[6].total = 124;
  assert.throws(() => validateTeamSearchPages(changed, 'LG'), /count changed/);
  const short = structuredClone(pages);
  short[6].players.pop();
  assert.throws(() => validateTeamSearchPages(short, 'LG'), /incomplete/);
});

test('runner preserves last-good bytes on fetch failure and corrupt state', async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { runMonitor } = await import('../scripts/monitor-player-affiliations.mjs');
  const dir = await fs.mkdtemp(path.join(process.env.OPENCLAW_REVIEW_ROOT || process.cwd(), 'affiliation-test-'));
  try {
    const current = await snapshot();
    const rosterPath = path.join(dir, 'roster.json');
    const affiliationsPath = path.join(dir, 'affiliations.json');
    await fs.writeFile(affiliationsPath, '[]');
    await fs.writeFile(rosterPath, JSON.stringify(current.players));
    assert.equal((await runMonitor({ output: dir, rosterPath, affiliationsPath, fetchTeam: async code => rows(code) })).status, 'no_change');
    const before = await fs.readFile(path.join(dir, 'last-good.json'), 'utf8');
    assert.equal((await runMonitor({ output: dir, rosterPath, affiliationsPath, fetchTeam: async () => { throw new Error('HTTP 503'); } })).status, 'source_error');
    assert.equal(await fs.readFile(path.join(dir, 'last-good.json'), 'utf8'), before);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'result.json'))).status, 'source_error');
    await fs.writeFile(path.join(dir, 'last-good.json'), '{broken');
    let fetched = false;
    assert.equal((await runMonitor({ output: dir, rosterPath, affiliationsPath, fetchTeam: async code => { fetched = true; return rows(code); } })).status, 'source_error');
    assert.equal(fetched, false);
    assert.equal(await fs.readFile(path.join(dir, 'last-good.json'), 'utf8'), '{broken');
  } finally {
    await fs.rm(dir, { recursive: true });
  }
});

test('pager uses visible page labels, not absolute numbered-button IDs', async () => {
  const { pageEventTarget } = await import('../scripts/lib/kbo-player-search.mjs');
  const prefix = 'ctl00$ctl00$ctl00$cphContents$cphContents$cphContents$ucPager$';
  const link = (slot, label) => `<a href="javascript:__doPostBack(&#39;${prefix}btnNo${slot}&#39;,&#39;&#39;)">${label}</a>`;
  assert.equal(pageEventTarget(link(1, 6) + link(2, 7), 7), prefix + 'btnNo2');
  assert.equal(pageEventTarget(link(1, 1) + link(2, 2), 2), prefix + 'btnNo2');
  assert.equal(pageEventTarget(link(5, 5) + prefix + 'btnNext', 6), prefix + 'btnNext');
  assert.throws(() => pageEventTarget(link(1, 6), 7), /missing/);
});

const move = (player, fromTeamId, toTeamId, effectiveDate = '2026-12-03') => ({
  kboId: player.kboId, name: player.name, fromTeamId, toTeamId, effectiveDate,
  announcedAt: effectiveDate, backNo: '-', sourceUrl: 'https://www.ssglanders.com/media/news/detail?idx=19964',
});
test('latest effective ledger explains source lag without reverse candidate or fingerprint noise', async () => {
  const current = await snapshot();
  const roster = structuredClone(current.players);
  roster[0].teamId = 8;
  const result = compareSnapshot(current, roster, null, [move(roster[0], 1, 8)]);
  assert.equal(result.status, 'source_lagging');
  assert.equal(result.candidates.length, 0);
  assert.equal(result.sourceLagging[0].currentTeamId, 8);
  assert.equal(result.sourceLagging[0].sourceTeamId, 1);
  assert.equal(result.fingerprint, compareSnapshot(current, current.players).fingerprint);
});
test('future, older-chain and unexplained changes do not suppress candidates', async () => {
  const current = await snapshot();
  const roster = structuredClone(current.players);
  roster[0].teamId = 8;
  assert.equal(compareSnapshot(current, roster, null, [move(roster[0], 1, 8, '2026-12-06')]).candidates[0].status, 'needs_evidence');
  assert.equal(compareSnapshot(current, roster).candidates[0].status, 'needs_evidence');
  roster[0].teamId = 7;
  const chain = [move(roster[0], 1, 8, '2026-12-01'), move(roster[0], 8, 7, '2026-12-03')];
  assert.equal(compareSnapshot(current, roster, null, chain).candidates[0].status, 'needs_evidence');
});
test('malformed, name-mismatched and conflicting ledgers cannot hide signals', async () => {
  const current = await snapshot();
  const roster = structuredClone(current.players);
  roster[0].teamId = 8;
  const event = move(roster[0], 1, 8);
  assert.throws(() => compareSnapshot(current, roster, null, [{ ...event, name: '다른선수' }]), /Invalid affiliation/);
  assert.throws(() => compareSnapshot(current, roster, null, [event, event]), /Conflicting affiliation/);
  assert.throws(() => compareSnapshot(current, roster, null, [{ ...event, effectiveDate: '2026-02-30' }]), /Invalid affiliation/);
});
