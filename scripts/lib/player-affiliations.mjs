/** Officially announced current affiliations, independent of historical season stats. */
const TEAMS = { 1: 'LG', 2: '두산', 3: 'KT', 4: 'SSG', 5: 'NC', 6: 'KIA', 7: '롯데', 8: '삼성', 9: '한화', 10: '키움' };
const validDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
export const todayKst = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export function applyPlayerAffiliations(roster, events, asOf = todayKst()) {
  if (!Array.isArray(roster) || !Array.isArray(events) || !validDate(asOf)) throw new Error('Invalid affiliation input');
  const byId = new Map(roster.map(p => [String(p.kboId), p]));
  if (byId.size !== roster.length) throw new Error('Duplicate roster ID');
  const latest = new Map();
  const seen = new Set();
  const previous = new Map();
  for (const event of [...events].sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)))) {
    const { kboId, name, fromTeamId, toTeamId, effectiveDate, announcedAt, sourceUrl, backNo } = event;
    const player = byId.get(kboId);
    let url;
    try { url = new URL(sourceUrl); } catch { throw new Error(`Invalid source URL: ${kboId}`); }
    if (!player || player.name !== name || !TEAMS[fromTeamId] || !TEAMS[toTeamId] || fromTeamId === toTeamId ||
        !validDate(effectiveDate) || !validDate(announcedAt) || announcedAt > effectiveDate ||
        url.protocol !== 'https:' || url.username || url.password || !/^(\d{1,3}|-|\?)$/.test(backNo ?? '')) {
      throw new Error(`Invalid affiliation event: ${kboId}`);
    }
    const key = `${kboId}:${effectiveDate}`;
    if (seen.has(key)) throw new Error(`Conflicting affiliation date: ${key}`);
    seen.add(key);
    const prev = previous.get(kboId);
    if (prev && prev.toTeamId !== fromTeamId) throw new Error(`Broken affiliation chain: ${kboId}`);
    previous.set(kboId, event);
    if (effectiveDate <= asOf) latest.set(kboId, event);
  }
  return roster.map(player => {
    const event = latest.get(String(player.kboId));
    if (!event) return { ...player };
    // Reject an unrelated third team instead of silently undoing an unrecorded later trade.
    const allowed = events.filter(e => e.kboId === event.kboId && e.effectiveDate <= asOf)
      .flatMap(e => [e.fromTeamId, e.toTeamId]);
    if (!allowed.includes(player.teamId)) throw new Error(`Unexpected current team: ${player.kboId}`);
    return { ...player, teamId: event.toTeamId, team: TEAMS[event.toTeamId], backNo: player.teamId === event.toTeamId ? player.backNo : event.backNo };
  });
}
