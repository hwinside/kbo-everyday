import { createHash } from 'node:crypto';
import { applyPlayerAffiliations } from './player-affiliations.mjs';
import { KBO_TEAM_CODES, normalizePlayerName } from './kbo-player-search.mjs';

const SOURCE = 'https://www.koreabaseball.com/Player/Search.aspx';
const key = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Read-only signal, never an approved transfer or a roster mutation. */
export async function collectSnapshot(fetchTeam, observedAt = new Date().toISOString()) {
  const players = [];
  const teams = [];
  const ids = new Set();
  for (const code of KBO_TEAM_CODES) {
    const rows = await fetchTeam(code);
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`empty team: ${code}`);
    for (const row of rows) {
      if (row.teamCode !== code || row.teamId !== KBO_TEAM_CODES.indexOf(code) + 1 ||
          !/^\d+$/.test(String(row.kboId)) || !normalizePlayerName(row.name) || ids.has(String(row.kboId))) {
        throw new Error(`invalid or duplicate player: ${code}/${row.kboId}`);
      }
      ids.add(String(row.kboId));
      players.push({ kboId: String(row.kboId), name: row.name, teamId: row.teamId });
    }
    teams.push({ code, count: rows.length });
  }
  return { schemaVersion: 1, source: SOURCE, observedAt, teams, players };
}

export function validateSnapshot(snapshot) {
  if (snapshot?.schemaVersion !== 1 || snapshot.source !== SOURCE ||
      !Number.isFinite(Date.parse(snapshot.observedAt)) ||
      !Array.isArray(snapshot.teams) || snapshot.teams.length !== 10 || !Array.isArray(snapshot.players)) {
    throw new Error('invalid snapshot contract');
  }
  const ids = new Set();
  for (const player of snapshot.players) {
    if (!/^\d+$/.test(player.kboId) || !normalizePlayerName(player.name) ||
        !Number.isInteger(player.teamId) || player.teamId < 1 || player.teamId > 10 || ids.has(player.kboId)) {
      throw new Error('invalid snapshot identity');
    }
    ids.add(player.kboId);
  }
  KBO_TEAM_CODES.forEach((code, index) => {
    const team = snapshot.teams[index];
    if (team?.code !== code || !Number.isInteger(team.count) || team.count < 1 ||
        snapshot.players.filter(p => p.teamId === index + 1).length !== team.count) {
      throw new Error(`incomplete snapshot: ${code}`);
    }
  });
}

export function compareSnapshot(snapshot, roster, previous = null, affiliations = []) {
  validateSnapshot(snapshot);
  if (previous) {
    validateSnapshot(previous);
    if (Date.parse(snapshot.observedAt) <= Date.parse(previous.observedAt)) throw new Error('non-monotonic snapshot');
    for (let i = 0; i < 10; i++) {
      if (snapshot.teams[i].count < previous.teams[i].count * 0.8) throw new Error(`team count drop: ${snapshot.teams[i].code}`);
    }
  }
  if (!Array.isArray(roster) || !roster.length) throw new Error('missing canonical roster');
  const canonical = new Map();
  for (const player of roster) {
    const id = String(player.kboId);
    if (!id || id === 'undefined' || !normalizePlayerName(player.name) || canonical.has(id)) throw new Error('ambiguous canonical roster');
    canonical.set(id, player);
  }
  const asOf = new Date(Date.parse(snapshot.observedAt) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // Reuse the ledger contract: exact ID/name, valid dates/teams, no duplicate
  // dates or broken chains. Invalid evidence fails closed; it never hides a signal.
  applyPlayerAffiliations(roster, affiliations, asOf);
  const latest = new Map();
  for (const event of affiliations) {
    if (event.effectiveDate <= asOf && (!latest.has(event.kboId) ||
        event.effectiveDate > latest.get(event.kboId).effectiveDate)) latest.set(event.kboId, event);
  }
  const sourceLagging = [];
  const candidates = [];
  for (const player of snapshot.players) {
    const known = canonical.get(player.kboId);
    const status = !known || normalizePlayerName(known.name) !== normalizePlayerName(player.name)
      ? 'identity_hold' : known.teamId !== player.teamId ? 'needs_evidence' : null;
    if (!status) continue;
    const event = latest.get(player.kboId);
    if (status === 'needs_evidence' && event?.fromTeamId === player.teamId &&
        event.toTeamId === known.teamId) {
      sourceLagging.push({ canonicalKboId: player.kboId, name: known.name,
        status: 'source_lagging', sourceTeamId: player.teamId, currentTeamId: known.teamId,
        effectiveDate: event.effectiveDate, source: SOURCE, sourceUrl: event.sourceUrl });
      continue;
    }
    const signal = { canonicalKboId: known ? player.kboId : null, sourceKboId: player.kboId,
      name: player.name, canonicalName: known?.name ?? null,
      fromTeamId: known?.teamId ?? null, toTeamId: player.teamId, status };
    candidates.push({ signalKey: key(signal), ...signal, effectiveDate: null,
      source: SOURCE, observedAt: snapshot.observedAt });
  }
  // Missing players are not classified as released. An old KBO team can also be stale.
  // No announcement date, move type or effective date is inferred from this snapshot.
  return { schemaVersion: 1, status: candidates.length ? 'candidates' : sourceLagging.length ? 'source_lagging' : 'no_change',
    observedAt: snapshot.observedAt, candidates, sourceLagging,
    fingerprint: key(candidates.map(({ signalKey }) => signalKey).sort()) };
}
