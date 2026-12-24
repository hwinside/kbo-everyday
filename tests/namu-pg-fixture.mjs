// Local replay only. New vectors are deliberately synthetic; never load this output into production.
import fs from "node:fs";
import assert from "node:assert/strict";
import { preparePilot } from "../scripts/baseball-qa/rag/namu-pilot.mjs";
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const [file, dir] = process.argv.slice(2),
  snapshots = read(file),
  result = [];
for (const [name, id, i] of [
  ["임지열", "64340", 1],
  ["정철원", "68242", 2],
]) {
  const { src, rows } = snapshots[name],
    page = read(`${dir}/phone${i}.json`);
  const plan = preparePilot(name, id, { src, rows }, page);
  let calls = 0;
  const payload = await plan.materialize(async () => {
    calls++;
    return Array(768).fill(2);
  });
  assert.equal(calls, plan.summary.embeddings);
  assert.equal(payload.next.length, i === 1 ? 7 : 14);
  result.push({ src, rows, ...payload });
}
process.stdout.write(JSON.stringify(result));
