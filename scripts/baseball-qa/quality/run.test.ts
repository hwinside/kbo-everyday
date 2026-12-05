import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { QaDeps, QaResult } from '../../../src/lib/baseball-qa/pipeline';
import { runQuality, type RunnerRuntime } from './run';

const result: QaResult = { status: 200, answer: 'synthetic answer', source: 'dictionary', remaining: 99 };
const clock = '2026-12-05T08:00:00Z';
const glossary = [{ term: 'fixture term', aliases: ['fixture alias'], answer: 'frozen answer' }];
const forbidden = async (): Promise<never> => { throw new Error('unexpected production port'); };
function runtime(answerQuestion: RunnerRuntime['answerQuestion']): RunnerRuntime {
  const deps: QaDeps = {
    loadGlossary: forbidden, loadPlayers: forbidden, callLlm: forbidden,
    mapGlossaryDefinition: forbidden, normalizeQuestionLlm: forbidden,
    callOfficialRagLlm: forbidden, searchOfficialRag: forbidden,
    getCache: forbidden, setCache: forbidden, reserveDaily: forbidden, log: forbidden,
  };
  return { answerQuestion, makeDeps: () => deps, mapGlossaryDefinition: forbidden };
}
function fixture(turns = false) {
  const parent = path.resolve('.qa-tmp');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'runner-integration-'));
  const rows = (turns ? [['a', 0], ['a', 1], ['b', 0]] : [['a', 0]]).map(([conversationId, turnIndex], i) => ({
    caseId: `synthetic-${i}`, conversationId, turnIndex, question: `synthetic question ${i}`,
    asOf: null, profileSnapshot: null, evidenceSnapshotId: 'synthetic-evidence',
  }));
  const input = path.join(dir, 'cases.json');
  fs.writeFileSync(input, JSON.stringify(rows));
  const snapshot = path.join(dir, 'evidence.json');
  return {
    dir,
    args(mode: 'capture' | 'replay', name: string, budget = 3) {
      return [`--mode=${mode}`, `--input=${input}`, `--snapshot=${snapshot}`, `--out=${path.join(dir, name)}`,
        `--clock=${clock}`, '--model-config-id=synthetic-no-provider', `--max-model-calls=${budget}`];
    },
    read(name: string) { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); },
  };
}

test('run.ts capture/replay routes mapper through frozen glossary, not production mapper', async () => {
  const f = fixture();
  let liveReads = 0;
  let productionMapperCalls = 0;
  const mapped: unknown[] = [];
  const fake = runtime(async (_user, question, deps) => {
    const entries = await deps.loadGlossary();
    await deps.mapGlossaryDefinition!(question, entries.map(entry => entry.term));
    return result;
  });
  const production = fake.makeDeps(0);
  production.loadGlossary = async () => { liveReads++; return glossary; };
  production.mapGlossaryDefinition = async () => { productionMapperCalls++; return { term: null, inputTokens: null, outputTokens: null }; };
  fake.mapGlossaryDefinition = async (_question, _candidates, entries) => {
    mapped.push(entries);
    return { term: null, inputTokens: null, outputTokens: null };
  };
  await runQuality(f.args('capture', 'capture.json'), fake);
  production.loadGlossary = forbidden;
  await runQuality(f.args('replay', 'replay.json'), fake);
  assert.equal(liveReads, 1);
  assert.equal(productionMapperCalls, 0);
  assert.deepEqual(mapped, [glossary, glossary]);
  for (const name of ['capture.json', 'replay.json']) {
    const run = f.read(name);
    assert.equal(run.complete, true);
    assert.equal(run.rows[0].status, 'collected');
    assert.equal(run.modelCalls, 1);
    assert.equal(run.rows[0].trace[0].port, 'mapGlossaryDefinition');
    assert.equal(run.qualityVerdict, 'UNASSESSED');
  }
  assert.equal(f.read('capture.json').snapshotHash, f.read('replay.json').snapshotHash);
});

for (const fault of ['missing', 'network', 'budget', 'provider'] as const) {
  test(`run.ts keeps swallowed ${fault} invalid, blocks dependent turn, preserves unrelated turn`, async () => {
    const f = fixture(true);
    await runQuality(f.args('capture', 'capture.json'), runtime(async () => result));
    const visited: string[] = [];
    const fake = runtime(async (_user, question, deps) => {
      visited.push(question);
      if (question.endsWith('0')) {
        try {
          if (fault === 'missing') await deps.loadPlayers();
          else if (fault === 'network') await fetch('https://unexpected.invalid/data');
          else await deps.callLlm(question);
        } catch { /* A real pipeline can swallow failures and return a fallback. */ }
      }
      return result;
    });
    let providerCalls = 0;
    fake.makeDeps(0).callLlm = async () => { providerCalls++; throw new Error('synthetic provider failure'); };
    const originalFetch = globalThis.fetch;
    let escapedRequests = 0;
    const sentinelFetch: typeof fetch = async () => { escapedRequests++; throw new Error('network escaped'); };
    globalThis.fetch = sentinelFetch;
    try {
      await runQuality(f.args('replay', 'replay.json', fault === 'budget' ? 0 : 3), fake);
      assert.equal(globalThis.fetch, sentinelFetch);
    } finally { globalThis.fetch = originalFetch; }
    const run = f.read('replay.json');
    assert.equal(run.complete, true);
    assert.deepEqual(run.rows.map((row: { status: string }) => row.status), ['invalid', 'invalid', 'collected']);
    const violation = { missing: 'missing:loadPlayers', network: 'unexpected-network', budget: 'model-budget', provider: 'model-failed:callLlm' }[fault];
    assert.deepEqual(run.rows[0].violations, [violation]);
    assert.deepEqual(visited, ['synthetic question 0', 'synthetic question 2']);
    assert.equal(escapedRequests, 0);
    assert.equal(providerCalls, fault === 'provider' ? 1 : 0);
    assert.equal(run.modelCalls, fault === 'provider' ? 1 : 0);
  });
}

test('run.ts restores fetch even when adapter setup throws before collecting rows', async () => {
  const f = fixture();
  await runQuality(f.args('capture', 'capture.json'), runtime(async () => result));
  const fake = runtime(async () => result);
  fake.makeDeps = () => { throw new Error('synthetic setup failure'); };
  const original = globalThis.fetch;
  await assert.rejects(runQuality(f.args('replay', 'replay.json'), fake), /synthetic setup failure/);
  assert.equal(globalThis.fetch, original);
});
