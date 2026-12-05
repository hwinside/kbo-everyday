// Reviewer-run: node --test scripts/baseball-qa/quality/artifacts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, evidenceTape, pairRuns, validateCases } from './artifacts.mjs';
const row = { caseId: 'a', conversationId: 'c', turnIndex: 0, question: '보크', asOf: null, profileSnapshot: null, evidenceSnapshotId: 'invariant' };
test('case identity and conversation gaps rejected', () => {
  assert.equal(validateCases([row]).length, 1);
  assert.throws(() => validateCases([row, row]));
  assert.throws(() => validateCases([{ ...row, turnIndex: 1 }]));
  assert.throws(() => validateCases([{ ...row, asOf: 'yesterday' }]));
  assert.throws(() => validateCases([{ ...row, profileSnapshot: {} }]));
});
test('capture preserves immutable evidence and replay never calls live loader', async () => {
  const tape = evidenceTape('capture');
  const input = [{ content: 'official', revision: '2026' }];
  const output = await tape.read('official', ['q'], async () => input);
  input[0].content = 'changed'; output[0].content = 'mutated';
  const replay = evidenceTape('replay', tape.entries);
  const actual = await replay.read('official', ['q'], () => { throw Error('LIVE'); });
  assert.equal(actual[0].content, 'official');
});
test('changed query is sticky invalid, not empty evidence or fallback', async () => {
  const replay = evidenceTape('replay');
  await assert.rejects(replay.read('official', ['new query'], () => []));
  assert.deepEqual(replay.violations, ['missing:official']);
});
test('snapshot corruption rejected', async () => {
  const tape = evidenceTape('capture');
  await tape.read('official', ['q'], async () => ['truth']);
  Object.values(tape.entries)[0].value = ['fabricated'];
  const replay = evidenceTape('replay', tape.entries);
  await assert.rejects(replay.read('official', ['q'], () => []));
  assert.deepEqual(replay.violations, ['corrupt:official']);
});
test('failed reads never become cached empty success', async () => {
  const tape = evidenceTape('capture');
  await assert.rejects(tape.read('official', [], async () => { throw Error('offline'); }));
  assert.equal(Object.keys(tape.entries).length, 0);
  assert.equal(tape.violations.length, 1);
});
const run = () => ({ schema: 'yaj-quality-run/v1', mode: 'replay', scope: 'scope', casesHash: 'cases', snapshotHash: 'snapshot', clock: 'clock', modelConfigId: 'model', complete: true, rows: [{ caseId: 'a', status: 'collected' }] });
test('pair refuses changed snapshots, clocks, model, missing rows and incomplete files', () => {
  for (const key of ['snapshotHash', 'casesHash', 'clock', 'modelConfigId', 'scope']) assert.throws(() => pairRuns(run(), { ...run(), [key]: 'different' }));
  assert.throws(() => pairRuns(run(), { ...run(), complete: false }));
  assert.throws(() => pairRuns(run(), { ...run(), rows: [] }));
});
test('invalid rows stay in denominator and are not graded as success', () => {
  const head = run(); head.rows[0].status = 'invalid';
  const pairs = pairRuns(run(), head);
  assert.equal(pairs.length, 1); assert.equal(pairs[0].comparable, false); assert.equal(pairs[0].grade, null);
});
test('hash stable across object key order; unsupported inputs rejected', () => {
  assert.equal(digest({ b: 2, a: 1 }), digest({ a: 1, b: 2 }));
  assert.throws(() => digest([() => {}]));
});
