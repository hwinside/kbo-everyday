#!/usr/bin/env node
/** Dry-run by default. --write updates only roster SSOT; --check fails on drift. */
import fs from 'node:fs';
import { applyPlayerAffiliations } from './lib/player-affiliations.mjs';
const rosterPath = new URL('../src/lib/constants/players-roster.json', import.meta.url);
const eventsPath = new URL('../src/lib/constants/player-affiliations.json', import.meta.url);
const raw = fs.readFileSync(rosterPath, 'utf8');
const roster = JSON.parse(raw);
const next = applyPlayerAffiliations(roster, JSON.parse(fs.readFileSync(eventsPath, 'utf8')));
const changes = next.flatMap((p, i) => JSON.stringify(p) === JSON.stringify(roster[i]) ? [] : [{ kboId: p.kboId, name: p.name, from: roster[i].team, to: p.team, backNo: p.backNo }]);
console.log(JSON.stringify({ mode: process.argv.includes('--write') ? 'write' : 'dry-run', changes }, null, 2));
if (process.argv.includes('--check') && changes.length) process.exitCode = 1;
else if (process.argv.includes('--write') && changes.length) {
  // Keep concurrent edits intact; validate the complete result before any write.
  if (fs.readFileSync(rosterPath, 'utf8') !== raw) throw new Error('Roster changed during application');
  fs.writeFileSync(rosterPath, JSON.stringify(next, null, 2) + (raw.endsWith('\n') ? '\n' : ''));
}
