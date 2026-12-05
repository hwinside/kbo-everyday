import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fetchTeamSearchEntries } from './lib/kbo-player-search.mjs';
import { collectSnapshot, compareSnapshot } from './lib/affiliation-monitor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
async function optionalJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function atomicJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await fs.rename(temporary, file);
}
export async function runMonitor({ output, rosterPath = path.join(root, 'src/lib/constants/players-roster.json'), affiliationsPath = path.join(root, 'src/lib/constants/player-affiliations.json'), fetchTeam = fetchTeamSearchEntries }) {
await fs.mkdir(output, { recursive: true });
try {
  const previous = await optionalJson(path.join(output, 'last-good.json'));
  const previousResult = await optionalJson(path.join(output, 'result.json'));
  const roster = JSON.parse(await fs.readFile(rosterPath, 'utf8'));
  const affiliations = JSON.parse(await fs.readFile(affiliationsPath, 'utf8'));
  const snapshot = await collectSnapshot(fetchTeam);
  const result = compareSnapshot(snapshot, roster, previous, affiliations);
  result.notify = previousResult?.fingerprint !== result.fingerprint || previousResult?.status === 'source_error';
  await atomicJson(path.join(output, 'last-good.json'), snapshot);
  await atomicJson(path.join(output, 'result.json'), result);
  return result;
} catch (error) {
  // Preserve the last complete snapshot. Never translate an error into no_change.
  await atomicJson(path.join(output, 'result.json'), {
    schemaVersion: 1, status: 'source_error', observedAt: new Date().toISOString(),
    error: error.message, notify: true,
  });
  return { status: 'source_error' };
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const output = path.resolve(process.env.AFFILIATION_OUTPUT_DIR || path.join(root, 'state/affiliation-monitor'));
  const result = await runMonitor({ output });
  console.log(JSON.stringify({ status: result.status, candidates: result.candidates?.length, notify: result.notify }));
  if (result.status === 'source_error') process.exitCode = 1;
}
