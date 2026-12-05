import affiliations from "@/lib/constants/player-affiliations.json";
import { getTeamById } from "@/lib/constants/teams";
import roster from "@/lib/constants/players-roster.json";
import { canonicalKboId, resolvePlayer } from "@/lib/utils/resolve-player";
import type { RosterPlayer } from "@/types/api";

/** Provider IDs disambiguate same-team, same-role names. Never fall back from a bad ID. */
export function resolveBoxscorePlayer(q: { name: string; teamId: number; sourceId?: unknown; gameDate?: string }) {
  if (q.gameDate !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(q.gameDate) || !Number.isFinite(Date.parse(q.gameDate)) || new Date(q.gameDate).toISOString().slice(0, 10) !== q.gameDate)) return null;
  // Project affiliation at the game date, never change the current roster or stored stats.
  const gameRoster = (roster as RosterPlayer[]).map(p => {
    if (!q.gameDate) return p;
    const moves = affiliations.filter(e => e.kboId === p.kboId).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    if (!moves.length) return p;
    let teamId = moves[0].fromTeamId;
    for (const move of moves) {
      if (move.effectiveDate > q.gameDate) break;
      teamId = move.toTeamId;
    }
    return { ...p, teamId, team: getTeamById(teamId)!.shortName };
  });
  if (q.sourceId == null || q.sourceId === "") {
    // Legacy fixtures/providers without IDs retain the existing unique-name guard.
    return resolvePlayer({ name: q.name, teamId: q.teamId }, gameRoster);
  }
  if (typeof q.sourceId !== "string" && typeof q.sourceId !== "number") return null;
  const id = String(q.sourceId).trim();
  if (!/^\d{5}$/.test(id)) return null;
  const canonical = canonicalKboId(id);
  const candidates = gameRoster.filter(
    (p) => p.kboId === canonical && p.teamId === q.teamId,
  );
  if (candidates.length !== 1) return null;
  // Verify name too, preserving registered foreign-name/alias normalization.
  // Batting is not a roster position: a pitcher can legitimately have a batting row.
  return resolvePlayer({ name: q.name, teamId: q.teamId }, candidates);
}
