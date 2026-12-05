import fs from 'node:fs';
import { pairRuns } from './artifacts.mjs';
const [basePath, headPath, out] = process.argv.slice(2);
if (!basePath || !headPath || !out) throw new Error('usage: pair.mjs base.json head.json new-output.json');
const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));
const head = JSON.parse(fs.readFileSync(headPath, 'utf8'));
const rows = pairRuns(base, head);
fs.writeFileSync(out, JSON.stringify({ schema: 'yaj-quality-pairs/v1', baseSha: base.sha, headSha: head.sha, snapshotHash: base.snapshotHash, rows, qualityVerdict: 'UNASSESSED' }, null, 2), { flag: 'wx', mode: 0o600 });
