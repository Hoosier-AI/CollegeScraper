// One photo look per team (2026-12-19, Evan: "one consistent picture for everyone on their team, and if a player does
// not have that identical picture then they can use another one"). pro-photos keeps each source's photo per player
// (club roster page, Wikidata/Commons portrait, the provider's headshot); this decides which source a team shows and
// which photo each player gets. Pure: tests/photos/teamLook.test.ts.
//
//   - A team with a club roster page we read shows the club's photos (even a small one beats a sharper Commons shot:
//     matching the team comes first), when the page gave at least LOOK_MIN of the squad a photo.
//   - Otherwise the provider's studio headshots (one style for every player), when at least LOOK_MIN have a real face.
//   - Otherwise the source covering most of the squad.
//   A player without the look's photo falls back club → provider → Commons (studio headshots before candid shots).

export type PhotoSource = 'club' | 'provider' | 'commons';

export interface PhotoCandidates {
  club: string | null; clubPx: number | null;
  commons: string | null; commonsPx: number | null;
  /** The provider's address; only a candidate when providerPx is set (judged a real face). */
  provider: string | null; providerPx: number | null;
}

export interface Pick { photo: string | null; source: PhotoSource | null; px: number | null }

/** The share of a squad a source must cover to be the team's look. */
export const LOOK_MIN = 0.4;
const ORDER: PhotoSource[] = ['club', 'provider', 'commons'];

export function photoOf(c: PhotoCandidates, s: PhotoSource): { url: string; px: number | null } | null {
  if (s === 'club') return c.club ? { url: c.club, px: c.clubPx } : null;
  if (s === 'commons') return c.commons ? { url: c.commons, px: c.commonsPx } : null;
  return c.provider && c.providerPx != null ? { url: c.provider, px: c.providerPx } : null;
}

/** The source a team shows, from its (adult) squad's candidates. Null when nobody has any photo. */
export function teamLook(squad: PhotoCandidates[], hasClubPage: boolean): PhotoSource | null {
  if (!squad.length) return null;
  const share = (s: PhotoSource) => squad.filter((c) => photoOf(c, s)).length / squad.length;
  if (hasClubPage && share('club') >= LOOK_MIN) return 'club';
  if (share('provider') >= LOOK_MIN) return 'provider';
  let best: PhotoSource | null = null, bestShare = 0;
  for (const s of ORDER) { const v = share(s); if (v > bestShare) { best = s; bestShare = v; } }
  return best;
}

/** A player's photo: the team look's when they have it, else the first they have in club → provider → Commons. */
export function pickPhoto(c: PhotoCandidates, look: PhotoSource | null): Pick {
  for (const s of look ? [look, ...ORDER.filter((o) => o !== look)] : ORDER) {
    const p = photoOf(c, s);
    if (p) return { photo: p.url, source: s, px: p.px };
  }
  return { photo: null, source: null, px: null };
}

/** The team a player's photo follows when they are in several squads: the lowest rank (see homeRank in the job), then
 *  the lowest team id so the choice is stable. */
export function homeTeam(teams: { teamId: number; rank: number }[]): number | null {
  if (!teams.length) return null;
  return [...teams].sort((a, b) => a.rank - b.rank || a.teamId - b.teamId)[0]!.teamId;
}
