import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSeasonRecord, type SeasonRecordRow, type SeasonRecordQuery } from '../src/lib/baseball-qa/stats/season-record';
import { answerQuestion, type QaDeps } from '../src/lib/baseball-qa/pipeline';

const now = Date.parse('2026-12-05T08:00:00Z');
const row: SeasonRecordRow = { player_key: '62404', kbo_id: '62404', name: '구자욱', team: '삼성', updated_at: new Date(now - 1000).toISOString(), avg: '.371', hr: 20, rbi: 80, hits: 156, ops: '.950' };
const query: SeasonRecordQuery = { table: 'batter', metric: 'avg', label: '타율', kind: 'rate' };
const resolve = (rows = [row], at = now, name = '구자욱', team = 'SSG') => resolveSeasonRecord(rows, query, '62404', at, name, team);

test('announced transfer preserves season team without weakening identity, freshness or team guards', () => {
  const result = resolve();
  assert.equal(result.kind, 'ok');
  if (result.kind === 'ok') { assert.equal(result.team, '삼성'); assert.equal(result.value, '0.371'); }
  for (const patch of [{team: 'LG'}, {team: null}, {kbo_id: '99999'}, {player_key: '99999'}, {name: '디아즈'}, {updated_at: 'invalid'}]) {
    assert.equal(resolve([{...row, ...patch}]).kind, 'inconsistent');
  }
  assert.equal(resolve([row, row]).kind, 'inconsistent');
  assert.equal(resolve([], now).kind, 'missing');
  assert.equal(resolve([row], now + 25 * 3600000).kind, 'stale');
  assert.equal(resolve([row], now, '구자욱', 'LG').kind, 'inconsistent');
  const before = Date.parse('2026-12-02T08:00:00Z');
  assert.equal(resolve([{...row, updated_at: new Date(before).toISOString()}], before).kind, 'inconsistent');
  assert.equal(resolveSeasonRecord([{...row, player_key: '99999', kbo_id: '99999'}], query, '99999', now, '구자욱', 'SSG').kind, 'inconsistent');
});

test('real question pipeline labels single and bundled 2026 answers with season team', async () => {
  const deps = {
    loadGlossary: async () => [],
    loadPlayers: async () => [{ kboId: '62404', name: '구자욱', team: 'SSG', position: '외야수' }],
    getCache: async () => null, setCache: async () => {},
    callLlm: async () => { throw new Error('must not infer stats'); },
    reserveDaily: async () => ({ allowed: true, remaining: 9 }), log: async () => {},
    getLlmState: async () => ({ started: false, result: null, ownerActive: false }),
    acquireLlmStart: async () => true, storeLlm: async () => {},
    now: () => now, enablePlayerRag: true,
    fetchCurrentSeasonRecord: async () => [row],
    fetchSeasonRecord: async () => { throw new Error('must not fall back'); },
  } as unknown as QaDeps;
  for (const question of ['구자욱 2026 시즌 성적 알려줘', '구자욱 2026 타율 알려줘']) {
    const answer = await answerQuestion('test-only', question, deps);
    assert.equal(answer.source, 'kbo_structured', answer.answer);
    assert.match(answer.answer, /구자욱\(삼성\)/);
    assert.match(answer.answer, /0\.371/);
    assert.doesNotMatch(answer.answer, /구자욱\(SSG\)/);
  }
});
