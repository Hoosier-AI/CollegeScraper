// Each US-scene team's photo look and each player's home team (2026-12-19), read by pro-photos' choose step and by the
// stat audit's photo:pro-team-match check. The rule itself is src/photos/teamLook.ts.
import { selectAll, selectIn, type Db } from '../../db/client.js';
import { isUsScene } from '../../sources/apiFootball/leagues.js';
import { isMinor } from '../../pro/minor.js';
import { homeTeam, photoOf, teamLook, type PhotoCandidates, type PhotoSource } from '../../photos/teamLook.js';
import { MLS_SITES } from '../../sources/clubs/mls.js';
import { NWSL_SITES } from '../../sources/clubs/nwsl.js';
import { NAMED_SITES, SE_API_SITES, USL_SITES } from '../../sources/clubs/usl.js';
import { PERSON_SITES } from '../../sources/clubs/schemaPeople.js';
import { LIGAMXF_SITES } from '../../sources/clubs/ligamxf.js';

/** A club whose own roster page we read for photos. */
export const hasClubPage = (teamId: number): boolean => !!(MLS_SITES[teamId] || NWSL_SITES[teamId] || NAMED_SITES[teamId] || USL_SITES[teamId] || SE_API_SITES[teamId] || PERSON_SITES[teamId] || LIGAMXF_SITES[teamId]);

/** Reserve and amateur leagues: a player who is also in a first-team squad follows that team's look. */
const SECOND_TIER = new Set([909, 256, 523, 1116, 1118]);
/** 0 = a US league's first teams, 1 = reserve/amateur US leagues, 2 = cups and foreign competitions of the US scene. */
export const homeRank = (leagueId: number, country: string | null): number => (SECOND_TIER.has(leagueId) ? 1 : country === 'USA' ? 0 : 2);

export const LOOK_COLS = 'id,display_name,photo,photo_source,photo_px,photo_provider,photo_provider_px,photo_club,photo_club_px,photo_commons,photo_commons_px,photo_checked_at,photo_blocked,birth_date';
export interface LookPlayer {
  id: number; display_name: string; photo: string | null; photo_source: string | null; photo_px: number | null;
  photo_provider: string | null; photo_provider_px: number | null; photo_club: string | null; photo_club_px: number | null;
  photo_commons: string | null; photo_commons_px: number | null; photo_checked_at: string | null; photo_blocked: boolean; birth_date: string | null;
}

export const candidatesOf = (p: LookPlayer): PhotoCandidates => ({
  club: p.photo_club, clubPx: p.photo_club_px, commons: p.photo_commons, commonsPx: p.photo_commons_px,
  provider: p.photo_provider ?? (p.photo_source == null || p.photo_source === 'provider' ? p.photo : null), providerPx: p.photo_provider_px,
});

/** Whether the team's look has a photo of this player (else they show another source's, or initials). */
export const hasLookPhoto = (p: LookPlayer | undefined, look: PhotoSource | null): boolean => !!p && !!look && !!photoOf(candidatesOf(p), look);

export interface TeamLooks {
  players: Map<number, LookPlayer>;
  /** player id → the team their photo follows */
  home: Map<number, number>;
  /** team id → its look (null: nobody on it has a photo) */
  look: Map<number, PhotoSource | null>;
  /** team id → its league (the best-ranked one when it plays in several) */
  leagueOf: Map<number, number>;
}

/** Every US-scene league's current squads, their players' photo candidates, each team's look and each player's home. */
export async function loadTeamLooks(db: Db): Promise<TeamLooks> {
  const leagues = (await selectAll<{ id: number; country: string | null; current_season: number | null }>(db, 'pro_leagues', 'id,country,current_season', (q) => q.eq('enabled', true).eq('scope', 'club').not('current_season', 'is', null)))
    .filter((l) => isUsScene(l.id, l.country));
  const rankOf = new Map<number, number>(), leagueOf = new Map<number, number>();
  for (const l of leagues) {
    const r = homeRank(l.id, l.country);
    for (const s of await selectAll<{ team_id: number }>(db, 'pro_standings', 'team_id', (q) => q.eq('league_id', l.id).eq('season', l.current_season!))) {
      if (!rankOf.has(s.team_id) || r < rankOf.get(s.team_id)!) { rankOf.set(s.team_id, r); leagueOf.set(s.team_id, l.id); }
    }
  }
  const squads = rankOf.size ? await selectIn<{ player_id: number; team_id: number }>(db, 'pro_squads', 'player_id,team_id', 'team_id', [...rankOf.keys()]) : [];
  const ids = [...new Set(squads.map((s) => s.player_id))];
  const players = new Map((ids.length ? await selectIn<LookPlayer>(db, 'pro_players', LOOK_COLS, 'id', ids) : []).map((p) => [p.id, p]));

  const teamsOf = new Map<number, { teamId: number; rank: number }[]>(), squadOf = new Map<number, number[]>();
  for (const s of squads) {
    teamsOf.set(s.player_id, [...(teamsOf.get(s.player_id) ?? []), { teamId: s.team_id, rank: rankOf.get(s.team_id) ?? 9 }]);
    squadOf.set(s.team_id, [...(squadOf.get(s.team_id) ?? []), s.player_id]);
  }
  const look = new Map<number, PhotoSource | null>();
  for (const [teamId, members] of squadOf) {
    // The look is decided on the adults we may show (minors keep the provider's photo by rule; blocked rows are out).
    const squad = members.map((id) => players.get(id)).filter((p): p is LookPlayer => !!p && !p.photo_blocked && !isMinor(p.birth_date)).map(candidatesOf);
    look.set(teamId, teamLook(squad, hasClubPage(teamId)));
  }
  const home = new Map<number, number>();
  for (const [pid, teams] of teamsOf) { const t = homeTeam(teams); if (t != null) home.set(pid, t); }
  return { players, home, look, leagueOf };
}
