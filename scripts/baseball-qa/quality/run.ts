/** Restricted invariant-question runner. Does not score answers or perform user/UI QA. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { QaDeps, QaResult } from '../../../src/lib/baseball-qa/pipeline';
import type { PreviousTurnRow } from '../../../src/lib/baseball-qa/context';
import { clone, digest, evidenceTape, validateCases } from './artifacts.mjs';

type Case = { caseId: string; conversationId: string; turnIndex: number; question: string; asOf: string | null; profileSnapshot: null; evidenceSnapshotId: string };
const scope = 'invariant-neutral-profile-fixed-retrieval/v1';
// Importable seam for offline integration tests; the CLI always uses production adapters.
export type RunnerRuntime = {
  answerQuestion: typeof import('../../../src/lib/baseball-qa/pipeline').answerQuestion;
  makeDeps: typeof import('../../../src/lib/baseball-qa/server').makeDeps;
  mapGlossaryDefinition: typeof import('../../../src/lib/baseball-qa/server').mapGlossaryDefinition;
};
export async function runQuality(argv: string[], runtime?: RunnerRuntime) {
  const arg = (key: string) => argv.find(a => a.startsWith(`--${key}=`))?.slice(key.length + 3);
  const required = (key: string) => { const value = arg(key); if (!value) throw new Error(`--${key}= required`); return value; };
  const mode = required('mode');
  if (!['capture', 'replay'].includes(mode)) throw new Error('mode must be capture or replay');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  if (fs.realpathSync(process.cwd()) !== fs.realpathSync(root)) throw new Error('run from this script repository root; separate process per revision');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('tracked tree must be clean');
  const sha = git('rev-parse', 'HEAD');
  const rows: Case[] = validateCases(JSON.parse(fs.readFileSync(required('input'), 'utf8')));
  const clock = required('clock');
  if (!/(Z|[+-]\d\d:\d\d)$/.test(clock) || !Number.isFinite(Date.parse(clock))) throw new Error('clock must include timezone');
  const modelConfigId = required('model-config-id'); // Non-secret, reviewer-controlled model/settings manifest ID.
  const maxCalls = Number(required('max-model-calls'));
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0) throw new Error('invalid model call budget');
  const out = path.resolve(required('out'));
  const snapshotPath = path.resolve(required('snapshot'));
  if (out === snapshotPath || fs.existsSync(out) || (mode === 'capture' && fs.existsSync(snapshotPath))) throw new Error('outputs must be new distinct paths');
  const casesHash = digest(rows);
  const captured = mode === 'replay' ? JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) : null;
  if (captured && (captured.schema !== 'yaj-quality-snapshot/v1' || captured.scope !== scope || captured.casesHash !== casesHash || captured.clock !== clock || digest(captured.entries) !== captured.entriesHash)) throw new Error('snapshot binding/integrity mismatch');
  const tape = evidenceTape(mode, captured?.entries ?? {});
  let calls = 0;
  const originalFetch = globalThis.fetch;
  try {
    // A swallowed unexpected live read must still invalidate the row.
    if (mode === 'replay') globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.protocol !== 'https:' || url.hostname !== 'generativelanguage.googleapis.com') {
        tape.violations.push('unexpected-network'); throw new Error('replay forbids live data access');
      }
      return originalFetch(input, init);
    };
    const { answerQuestion } = runtime ?? await import('../../../src/lib/baseball-qa/pipeline');
    const { makeDeps, mapGlossaryDefinition } = runtime ?? await import('../../../src/lib/baseball-qa/server');
    const { previousTurnFromSql } = await import('../../../src/lib/baseball-qa/previous-turn-row');
    const production = makeDeps(0);
    const previous = new Map<string, { row: Case; result: QaResult; storedText: string | null }>();
    const broken = new Set<string>();
    const output: unknown[] = [];
    fs.writeFileSync(out, '', { flag: 'wx', mode: 0o600 });
    const save = (complete: boolean) => fs.writeFileSync(out, JSON.stringify({ schema: 'yaj-quality-run/v1', scope, sha, casesHash, snapshotHash: digest(tape.entries), clock, modelConfigId, mode, complete, modelCalls: calls, maxModelCalls: maxCalls, rows: output, qualityVerdict: 'UNASSESSED' }, null, 2));
    for (const row of rows) {
      const offset = tape.violations.length;
      const trace: unknown[] = [];
      const start = performance.now();
      const now = Date.parse(row.asOf ?? clock);
      const prior = previous.get(row.conversationId);
      const context: PreviousTurnRow | null = prior ? previousTurnFromSql({ question: prior.row.question, answer: prior.result.answer ?? null, job_source: prior.result.source, answered_at: prior.row.asOf ?? clock, current_created_at: new Date(now).toISOString(), definition_llm_text: prior.storedText }) : null;
      let storedText: string | null = null;
      const model = <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
        if (calls >= maxCalls) { tape.violations.push('model-budget'); throw new Error('model call budget exhausted'); }
        calls++;
        let result: R;
        try { result = await fn(...args); }
        catch (error) { tape.violations.push(`model-failed:${name}`); throw error; }
        trace.push({ port: name, args: clone(args), result: clone(result) });
        return result;
      };
      // Explicit allowlist: never copy production write/durable/quota/cache ports.
      const deps: QaDeps = {
        loadGlossary: () => tape.read('loadGlossary', [], () => production.loadGlossary()),
        loadPlayers: () => tape.read('loadPlayers', [], () => production.loadPlayers()),
        searchOfficialRag: q => tape.read('searchOfficialRag', [q], () => production.searchOfficialRag!(q)),
        callLlm: model('callLlm', production.callLlm),
        mapGlossaryDefinition: model('mapGlossaryDefinition', async (question: string, candidates: string[]) => mapGlossaryDefinition(question, candidates, await tape.read('loadGlossary', [], () => production.loadGlossary()))),
        normalizeQuestionLlm: model('normalizeQuestionLlm', production.normalizeQuestionLlm!),
        callOfficialRagLlm: model('callOfficialRagLlm', production.callOfficialRagLlm!),
        now: () => now, loadPreviousTurn: async () => context,
        getCache: async () => null, setCache: async () => {},
        reserveDaily: async () => ({ allowed: true, remaining: 99 }),
        storeLlm: async result => { storedText = result.text; },
        log: async entry => { trace.push({ port: 'log', entry }); },
      };
      try {
        if (broken.has(row.conversationId)) throw new Error('prior turn invalid');
        const result = await answerQuestion(`qa-local-${row.conversationId}`, row.question, deps);
        if (tape.violations.length !== offset) throw new Error('snapshot/budget/network violation');
        previous.set(row.conversationId, { row, result, storedText });
        output.push({ caseId: row.caseId, status: 'collected', result, trace, elapsedMs: performance.now() - start, grade: null });
      } catch {
        broken.add(row.conversationId); previous.delete(row.conversationId);
        output.push({ caseId: row.caseId, status: 'invalid', violations: tape.violations.slice(offset), trace, elapsedMs: performance.now() - start, grade: null });
      }
      save(false);
    }
    if (mode === 'capture') fs.writeFileSync(snapshotPath, JSON.stringify({ schema: 'yaj-quality-snapshot/v1', scope, sourceSha: sha, capturedAt: new Date().toISOString(), clock, casesHash, entriesHash: digest(tape.entries), entries: tape.entries }, null, 2), { flag: 'wx', mode: 0o600 });
    save(true);
    console.log(`Collected ${output.length} rows; no quality PASS implied.`);
  } finally { globalThis.fetch = originalFetch; }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runQuality(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'runner failed'); process.exitCode = 1; });
}
