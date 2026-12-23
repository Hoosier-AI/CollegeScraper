// Typed write/read helpers over the college_* tables. Every write is a natural-key upsert.
import type { Db } from './client.js';
import { upsertChunked, selectAll } from './client.js';
import type { BoxScore, Coach, Division, Gender, PlayerBio, PlayerStatLine, Roster, RosterPlayer, ScheduleEntry, SeasonStats, SitePlatform } from '../model.js';
import { nameKey, splitName, displayName, cleanName } from '../normalize/names.js';
import { parseClassYear } from '../normalize/classYear.js';
import { normalizePosition } from '../normalize/position.js';
import { heightToCm } from '../normalize/height.js';
import { parseHometown } from '../normalize/hometown.js';
import { cleanHeadshotUrl } from '../normalize/headshots.js';
import { cityLabel, parseVenue } from '../normalize/venue.js';
import { conferenceName } from '../normalize/conferenceNames.js';
import { matchStatLine, resolveRoster, type KnownPlayerSeason, type StatLineCandidate } from '../identity/resolver.js';
import { log } from '../log.js';
import { MIN_FULL_ROSTER } from '../sources/sites/rosterSeason.js';

export interface SchoolRow {
  seo: string; ncaa_tid: number | null; name: string; long_name: string | null; athletics_url: string | null; athletics_host: string | null;
  site_platform: SitePlatform; site_detected_at: string | null; logo_svg_url: string | null; logo_dark_url: string | null;
}
export interface ProgramRow {
  id: string; school_seo: string; gender: Gender; ncaa_team_id: number | null; site_sport_slug: string | null; site_sport_id: number | null;
  site_team_slug: string | null; site_status: string; name: string; short_name: string | null; name6: string | null;
}
export interface ProgramSeasonRow { program_id: string; season: number; division: Division; conference_id: string | null }
export interface GameRow {
  id: string; season: number; game_date: string; gender: Gender; division: Division | null; home_program_id: string | null; away_program_id: string | null;
  home_name: string | null; away_name: string | null; home_score: number | null; away_score: number | null; status: string; ncaa_contest_id: number | null;
  site_game_refs: Record<string, string>; source_of_truth: 'site' | 'ncaa' | null; site_fetched_at: string | null; ncaa_fetched_at: string | null; live_stats_at?: string | null; detail_attempts: number; forfeit?: boolean;
  venue_name?: string | null; venue_city?: string | null; start_epoch?: number | null;
  broadcast?: string | null; watch_url?: string | null; broadcast_source?: string | null;
}

// ---------- schools / programs ----------
export async function upsertSchools(db: Db, rows: Partial<SchoolRow>[]): Promise<number> {
  return upsertChunked(db, 'college_schools', rows as Record<string, unknown>[], { onConflict: 'seo' });
}

export async function getSchool(db: Db, seo: string): Promise<SchoolRow | null> {
  const { data, error } = await db.from('college_schools').select('*').eq('seo', seo).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SchoolRow) ?? null;
}

export async function listSchools(db: Db, filter?: (q: any) => any): Promise<SchoolRow[]> {
  return selectAll<SchoolRow>(db, 'college_schools', '*', filter);
}

export async function upsertProgram(db: Db, row: Omit<Partial<ProgramRow>, 'id'> & { school_seo: string; gender: Gender; name: string }): Promise<ProgramRow> {
  const { data, error } = await db.from('college_programs').upsert(row as any, { onConflict: 'school_seo,gender' }).select('*').single();
  if (error) throw new Error(`upsert program ${row.school_seo}/${row.gender}: ${error.message}`);
  return data as ProgramRow;
}

export async function listPrograms(db: Db, filter?: (q: any) => any): Promise<ProgramRow[]> {
  return selectAll<ProgramRow>(db, 'college_programs', '*', filter);
}

export async function getProgram(db: Db, id: string): Promise<ProgramRow | null> {
  const { data, error } = await db.from('college_programs').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as ProgramRow) ?? null;
}

export async function upsertProgramSeasons(db: Db, rows: (ProgramSeasonRow & Record<string, unknown>)[]): Promise<number> {
  return upsertChunked(db, 'college_program_seasons', rows, { onConflict: 'program_id,season' });
}

export async function listProgramSeasons(db: Db, season: number, filter?: (q: any) => any): Promise<(ProgramSeasonRow & Record<string, unknown>)[]> {
  return selectAll(db, 'college_program_seasons', '*', (q) => { q = q.eq('season', season); return filter ? filter(q) : q; });
}

export async function upsertConference(db: Db, ncaaSeo: string, name: string, division: string | null): Promise<string> {
  // The curated name (data/conference-names.json) over the scoreboard's title-cased slug: the short form the site has
  // always shown ("ACC", "MAAC"), in both columns; the full name stays in the file.
  const curated = conferenceName(ncaaSeo);
  if (!curated) log.warn({ ncaaSeo, name }, 'conference name not curated: add it to data/conference-names.json');
  const row: Record<string, unknown> = curated ? { ncaa_seo: ncaaSeo, name: curated.short, short_name: curated.short, division } : { ncaa_seo: ncaaSeo, name, division };
  const { data, error } = await db.from('college_conferences').upsert(row, { onConflict: 'ncaa_seo' }).select('id').single();
  if (error) throw new Error(`upsert conference ${ncaaSeo}: ${error.message}`);
  return data.id as string;
}

export async function markProgramSeason(db: Db, programId: string, season: number, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('college_program_seasons').update(patch).eq('program_id', programId).eq('season', season);
  if (error) log.warn({ programId, season, err: error.message }, 'markProgramSeason failed');
}

// ---------- players / rosters ----------
export async function knownPlayerSeasons(db: Db, programId: string, host: string | null): Promise<KnownPlayerSeason[]> {
  const rows = await selectAll<any>(db, 'college_player_seasons',
    'id,player_id,program_id,season,jersey,class_year,is_redshirt,is_grad,hometown_raw,high_school,previous_school,college_players!inner(first_name,last_name,name_key,site_player_ids)',
    (q) => q.eq('program_id', programId));
  return rows.map((r) => ({
    playerSeasonId: r.id, playerId: r.player_id, programId: r.program_id, season: r.season,
    nameKey: r.college_players.name_key, firstName: r.college_players.first_name, lastName: r.college_players.last_name,
    jersey: r.jersey, classYear: r.class_year, isRedshirt: r.is_redshirt, isGrad: r.is_grad,
    sitePlayerId: host ? (r.college_players.site_player_ids?.[host] ?? null) : null,
    hometownRaw: r.hometown_raw, highSchool: r.high_school, previousSchool: r.previous_school,
  }));
}

export interface RosterWriteResult { created: number; linked: number; playerSeasonIds: Map<string, string>; lowConfidence: number; pruned: number; prunedKept: number; pruneRefused: boolean }

/** Resolve identities and upsert players + player_seasons for one program-season. With `prune` (a complete read of the
 *  current season: isFullSeasonRead), the season's roster rows this read no longer lists are removed (pruneRoster). */
export async function writeRoster(db: Db, programId: string, season: number, host: string | null, roster: Roster, source: 'site_json' | 'site_html', opts: { prune?: boolean } = {}): Promise<RosterWriteResult> {
  // A roster page that did not parse gives rows without a name (710 of them in 2026): never stored.
  roster = { ...roster, players: roster.players.filter((p) => /\p{L}/u.test(`${p.firstName ?? ''}${p.lastName ?? ''}`)) };
  const known = await knownPlayerSeasons(db, programId, host);
  const prior = known.filter((k) => k.season < season);
  const current = known.filter((k) => k.season === season);
  const resolved = resolveRoster(roster.players, prior, season, new Map(), current);
  let created = 0, linked = 0, lowConfidence = 0;
  const playerSeasonIds = new Map<string, string>();

  for (const r of resolved) {
    const p = r.roster;
    const key = nameKey(p.firstName, p.lastName);
    const home = parseHometown(p.hometownRaw);
    let playerId = r.playerId;
    const identity = {
      first_name: cleanName(p.firstName), last_name: cleanName(p.lastName), display_name: displayName(p.firstName, p.lastName), name_key: key,
      hometown_city: home.city, hometown_region: home.region, hometown_country: home.country, high_school: p.highSchool,
      // A roster page that lists a player without a photo today (a template change, a CDN hiccup) must not erase the
      // one we have: the key is left out of the write when there is nothing new (2026-12).
      ...(cleanHeadshotUrl(p.headshotUrl) ? { headshot_url: cleanHeadshotUrl(p.headshotUrl) } : {}), bio_url: p.bioUrl,
    };
    if (!playerId) {
      const { data, error } = await db.from('college_players').insert({ ...identity, site_player_ids: host && p.sitePlayerId ? { [host]: p.sitePlayerId } : {} }).select('id').single();
      if (error) throw new Error(`insert player ${key}: ${error.message}`);
      playerId = data.id as string;
      created += 1;
    } else {
      linked += 1;
      const patch: Record<string, unknown> = { ...identity };
      if (host && p.sitePlayerId) {
        const { data } = await db.from('college_players').select('site_player_ids').eq('id', playerId).maybeSingle();
        patch.site_player_ids = { ...(data?.site_player_ids ?? {}), [host]: p.sitePlayerId };
      }
      const { error } = await db.from('college_players').update(patch).eq('id', playerId);
      if (error) log.warn({ playerId, err: error.message }, 'player update failed');
    }
    const cls = parseClassYear(p.classRaw);
    const row = {
      player_id: playerId, program_id: programId, season, jersey: p.jersey, position: normalizePosition(p.positionRaw), position_raw: p.positionRaw,
      class_year: cls.year, class_raw: cls.raw, is_redshirt: cls.redshirt, is_grad: cls.grad, height_cm: heightToCm(p.heightRaw), weight_lb: p.weightLb,
      hometown_raw: p.hometownRaw, high_school: p.highSchool, previous_school: p.previousSchool, major: p.major, is_captain: p.isCaptain,
      ...(cleanHeadshotUrl(p.headshotUrl) ? { headshot_url: cleanHeadshotUrl(p.headshotUrl) } : {}), bio_url: p.bioUrl, source, confidence: r.playerId ? r.confidence : 1,
    };
    const { data, error } = await db.from('college_player_seasons').upsert(row, { onConflict: 'player_id,season,program_id' }).select('id').single();
    if (error) throw new Error(`upsert player_season ${key}: ${error.message}`);
    playerSeasonIds.set(p.sourceKey, data.id as string);
    if (r.confidence < 0.75 && r.playerId) lowConfidence += 1;
  }
  const pr = opts.prune && playerSeasonIds.size >= MIN_FULL_ROSTER ? await pruneRoster(db, programId, season, new Set(playerSeasonIds.values())) : { pruned: 0, kept: 0, refused: false };
  return { created, linked, playerSeasonIds, lowConfidence, pruned: pr.pruned, prunedKept: pr.kept, pruneRefused: pr.refused };
}

/** Rows a roster read wrote: the only ones pruning may remove (box-score-only rows come from games). */
const ROSTER_SOURCES = new Set(['site_json', 'site_html']);

/** Player-season ids among `ids` that played this season (or are pinned by hand): a box score line with minutes, a
 *  start or "participated"; a goal or assist; a school or computed season line with games; a ranking; a rating line
 *  with minutes; an identity override. These are never pruned: their stats point at them. */
export async function playerSeasonsWithAppearances(db: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const checks: [string, string, (q: any) => any][] = [
    ['college_game_player_stats', 'player_season_id', (q) => q.or('participated.eq.true,starter.eq.true,minutes.gt.0')],
    ['college_game_events', 'player_season_id', (q) => q],
    ['college_game_events', 'assist_player_season_id', (q) => q],
    ['college_site_season_stats', 'player_season_id', (q) => q.or('gp.gt.0,minutes.gt.0')],
    ['college_player_season_stats', 'player_season_id', (q) => q.gt('gp', 0)],
    ['college_player_ratings', 'player_season_id', (q) => q.or('starter.eq.true,minutes.gt.0')],
    ['college_rankings', 'player_season_id', (q) => q],
    ['college_identity_overrides', 'player_season_id', (q) => q],
  ];
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    for (const [table, col, filter] of checks) {
      const todo = chunk.filter((id) => !out.has(id));
      if (!todo.length) break;
      const rows = await selectAll<Record<string, string | null>>(db, table, col, (q) => filter(q.in(col, todo)));
      for (const r of rows) { const id = r[col]; if (id) out.add(id); }
    }
  }
  return out;
}

/**
 * After a complete read of the current season: the season's roster rows (site sources) for this program that the read
 * no longer lists are deleted, unless the player appeared this season (playerSeasonsWithAppearances; their box score
 * lines, events and season lines reference the row). This is what removes last season's players written under the new
 * season from the undated roster page, and players who left. Refused (nothing deleted) when it would remove more rows
 * than the read listed: a page that lists another team never empties a roster. The college_players row is kept.
 */
export async function pruneRoster(db: Db, programId: string, season: number, listed: Set<string>): Promise<{ pruned: number; kept: number; refused: boolean }> {
  const rows = await selectAll<{ id: string; source: string | null }>(db, 'college_player_seasons', 'id,source', (q) => q.eq('program_id', programId).eq('season', season));
  const gone = rows.filter((r) => !listed.has(r.id) && ROSTER_SOURCES.has(r.source ?? '')).map((r) => r.id);
  if (!gone.length) return { pruned: 0, kept: 0, refused: false };
  const played = await playerSeasonsWithAppearances(db, gone);
  const drop = gone.filter((id) => !played.has(id));
  if (drop.length > listed.size) {
    log.warn({ programId, season, drop: drop.length, listed: listed.size }, 'roster prune refused: more rows than the read lists');
    return { pruned: 0, kept: played.size, refused: true };
  }
  let pruned = 0;
  for (let i = 0; i < drop.length; i += 150) {
    const chunk = drop.slice(i, i + 150);
    const { data, error } = await db.from('college_player_seasons').delete().in('id', chunk).eq('program_id', programId).eq('season', season).select('id');
    if (error) { log.warn({ programId, season, err: error.message }, 'roster prune failed'); break; }
    pruned += (data ?? []).length;
  }
  if (pruned) log.info({ programId, season, pruned, kept: played.size }, 'roster pruned');
  return { pruned, kept: played.size, refused: false };
}

export async function writeCoaches(db: Db, programId: string, season: number, coaches: Coach[]): Promise<number> {
  let n = 0;
  for (const c of coaches) {
    const { firstName, lastName } = splitName(c.name);
    const key = nameKey(firstName, lastName);
    const { data: existing } = await db.from('college_coaches').select('id').eq('name_key', key).limit(1).maybeSingle();
    let coachId = existing?.id as string | undefined;
    if (!coachId) {
      const { data, error } = await db.from('college_coaches').insert({ name: cleanName(c.name), name_key: key, headshot_url: cleanHeadshotUrl(c.headshotUrl) }).select('id').single();
      if (error) { log.warn({ coach: c.name, err: error.message }, 'coach insert failed'); continue; }
      coachId = data.id as string;
    }
    const { error } = await db.from('college_coach_seasons').upsert({ coach_id: coachId, program_id: programId, season, title: c.title, is_head: c.isHead }, { onConflict: 'coach_id,program_id,season' });
    if (!error) n += 1;
  }
  return n;
}

export async function writeHonors(db: Db, playerSeasonId: string, bio: PlayerBio): Promise<number> {
  if (!bio.honors.length) return 0;
  const rows = bio.honors.map((text) => ({ player_season_id: playerSeasonId, text: text.slice(0, 300), source_url: bio.sourceUrl }));
  return upsertChunked(db, 'college_player_honors', rows, { onConflict: 'player_season_id,text', ignoreDuplicates: true });
}

export async function statLineCandidates(db: Db, programId: string, season: number): Promise<StatLineCandidate[]> {
  const rows = await selectAll<any>(db, 'college_player_seasons', 'id,jersey,college_players!inner(first_name,last_name,name_key)', (q) => q.eq('program_id', programId).eq('season', season));
  return rows.map((r) => ({ playerSeasonId: r.id, nameKey: r.college_players.name_key, firstName: r.college_players.first_name, lastName: r.college_players.last_name, jersey: r.jersey }));
}

/** Create a boxscore_only player + player_season for a line that matched nobody on the roster. */
export async function createBoxscoreOnlyPlayer(db: Db, programId: string, season: number, line: PlayerStatLine): Promise<string> {
  const key = nameKey(line.firstName, line.lastName);
  const { data: p, error: e1 } = await db.from('college_players').insert({
    first_name: cleanName(line.firstName), last_name: cleanName(line.lastName), display_name: displayName(line.firstName, line.lastName), name_key: key,
  }).select('id').single();
  if (e1) throw new Error(`insert boxscore-only player ${key}: ${e1.message}`);
  const { data: ps, error: e2 } = await db.from('college_player_seasons').insert({
    player_id: p.id, program_id: programId, season, jersey: line.jersey, position: normalizePosition(line.position), position_raw: line.position,
    source: 'boxscore_only', confidence: 0.5,
  }).select('id').single();
  if (e2) throw new Error(`insert boxscore-only player_season ${key}: ${e2.message}`);
  return ps.id as string;
}

export async function writeSiteSeasonStats(db: Db, programId: string, season: number, stats: SeasonStats, candidates: StatLineCandidate[]): Promise<{ written: number; unmatched: number }> {
  let written = 0, unmatched = 0;
  const rows: Record<string, unknown>[] = [];
  for (const l of stats.players) {
    const { firstName, lastName } = splitName(l.name);
    const m = matchStatLine({ ...emptyLine(l.sourceKey, firstName, lastName), jersey: l.jersey }, candidates);
    if (!m) { unmatched += 1; continue; }
    rows.push({ player_season_id: m.playerSeasonId, gp: l.gp, gs: l.gs, minutes: l.minutes, goals: l.goals, assists: l.assists, points: l.points,
      shots: l.shots, sog: l.sog, yc: l.yellow, rc: l.red, gwg: l.gwg, pk_g: l.pkGoals, pk_a: l.pkAttempts, ga: l.goalsAllowed, saves: l.saves, shutouts: l.shutouts, fetched_at: new Date().toISOString() });
  }
  const uniq = [...new Map(rows.map((r) => [r.player_season_id as string, r])).values()]; // two table lines matching one identity
  if (uniq.length) written = await upsertChunked(db, 'college_site_season_stats', uniq, { onConflict: 'player_season_id' });
  return { written, unmatched };
}

function emptyLine(sourceKey: string, firstName: string, lastName: string): PlayerStatLine {
  return { sourceKey, firstName, lastName, jersey: null, position: null, starter: false, participated: true, minutes: null, goals: null, assists: null, points: null,
    shots: null, sog: null, shotsOffTarget: null, pkGoals: null, pkAttempts: null, fouls: null, yellow: null, red: null, green: null, corners: null, offsides: null,
    isGoalie: false, goalsAllowed: null, saves: null, gkMinutes: null, gwg: null, unassistedGoals: null, firstGoals: null, otGoals: null, emptyNetGoals: null,
    tyingGoals: null, shootoutGoals: null, hatTrick: false };
}

// ---------- games ----------
export async function listGames(db: Db, season: number, filter?: (q: any) => any): Promise<GameRow[]> {
  return selectAll<GameRow>(db, 'college_games', '*', (q) => { q = q.eq('season', season); return filter ? filter(q) : q; });
}

export async function upsertGameByNcaa(db: Db, row: Record<string, unknown> & { ncaa_contest_id: number }): Promise<GameRow> {
  const { data, error } = await db.from('college_games').upsert(row, { onConflict: 'ncaa_contest_id' }).select('*').single();
  if (error) throw new Error(`upsert game ncaa ${row.ncaa_contest_id}: ${error.message}`);
  return data as GameRow;
}

export async function insertGame(db: Db, row: Record<string, unknown>): Promise<GameRow> {
  const { data, error } = await db.from('college_games').insert(row).select('*').single();
  if (error) {
    // Two schools of the same game read side by side (sync-site with concurrency): the other one inserted it a moment
    // ago. Use that row; the caller updates it like any game it found.
    if (/duplicate key|uq_college_games_fixture/i.test(error.message) && row.home_program_id && row.away_program_id) {
      const { data: found } = await db.from('college_games').select('*').eq('game_date', row.game_date as string).eq('home_program_id', row.home_program_id as string).eq('away_program_id', row.away_program_id as string).maybeSingle();
      if (found) return found as GameRow;
    }
    throw new Error(`insert game: ${error.message}`);
  }
  return data as GameRow;
}

export async function updateGame(db: Db, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('college_games').update(patch).eq('id', id);
  if (error) throw new Error(`update game ${id}: ${error.message}`);
}

export interface BoxScoreWrite {
  gameId: string;
  source: 'site' | 'ncaa';
  homeProgramId: string | null;
  awayProgramId: string | null;
  box: BoxScore;
  /** roster candidates per program id for player matching */
  candidates: Map<string, StatLineCandidate[]>;
  season: number;
  /** create boxscore_only player_seasons for unmatched lines (site source = tenant's own team only) */
  createMissing: boolean;
  /** An in-game snapshot from NCAA.com's live feed: rows are stored, but the header only gets `live_stats_at`
   * (never `ncaa_fetched_at`, status or scores), so the final fetch still happens and replaces them. */
  provisional?: boolean;
  /** Delete this source's team and player rows first (a final replacing provisional rows whose keys may differ). */
  replace?: boolean;
}

/** The game-header columns one box score write sets. Pure, so the provisional/final rules are testable. */
export function boxScoreHeaderPatch(box: BoxScore, source: 'site' | 'ncaa', opts: { provisional?: boolean }, now = new Date().toISOString()): Record<string, unknown> {
  if (opts.provisional) return { live_stats_at: now };
  const patch: Record<string, unknown> = { [source === 'site' ? 'site_fetched_at' : 'ncaa_fetched_at']: now };
  if (source === 'ncaa') patch.live_stats_at = null;
  // NCAA.com's header has read 0-0 over a box score whose own team totals carry the goals (four 2026 games, e.g. Barry
  // 3-2 Rollins): a 0-0 header gives way to the totals when they have goals.
  const th = box.home.totals?.goals, ta = box.away.totals?.goals;
  const zeroHeader = box.home.score === 0 && box.away.score === 0 && th != null && ta != null && th + ta > 0;
  if (box.status === 'final') Object.assign(patch, { status: 'final', home_score: zeroHeader ? th : box.home.score, away_score: zeroHeader ? ta : box.away.score, overtime: box.overtime, shootout: box.shootout });
  if (source === 'site') {
    // postseason / tournament are not taken from school box scores: most never set them, so writing them only reset
    // what NCAA.com's championship flags and classify-postseason (src/college/postseason.ts) had marked.
    Object.assign(patch, { attendance: box.attendance, duration_min: box.durationMin,
      officials: box.officials.length ? box.officials : null, neutral_site: box.neutral });
    // The box score's ground and city beat the schedule's, but a box score without them must not erase the schedule's.
    const v = parseVenue(box.venueCity, box.venueName);
    if (v.name) patch.venue_name = v.name;
    if (cityLabel(v)) patch.venue_city = cityLabel(v);
  }
  return patch;
}

export interface BoxScoreWriteResult { teamRows: number; playerRows: number; events: number; unmatched: number; createdPlayers: number; valid: boolean; problems: string[] }

/** Persist one box score (team stats, player stats, events, raw) under its source label and update the game header. */
export async function writeBoxScore(db: Db, w: BoxScoreWrite): Promise<BoxScoreWriteResult> {
  const { box, gameId, source } = w;
  const problems: string[] = [];
  const teamRows: Record<string, unknown>[] = [];
  const playerRows: Record<string, unknown>[] = [];
  let unmatched = 0, createdPlayers = 0;
  const sides: { team: BoxScore['home']; programId: string | null }[] = [
    { team: box.home, programId: w.homeProgramId },
    { team: box.away, programId: w.awayProgramId },
  ];
  for (const { team, programId } of sides) {
    if (!programId) { problems.push(`unresolved ${team.isHome ? 'home' : 'away'} program ${team.name}`); continue; }
    const t = team.totals;
    const oppGoals = team.isHome ? box.away.score : box.home.score;
    teamRows.push({
      game_id: gameId, program_id: programId, source, is_home: team.isHome,
      goals: t.goals ?? team.score, assists: t.assists, shots: t.shots, shots_on_goal: t.sog, shots_off_target: t.shotsOffTarget,
      corners: t.corners, fouls: t.fouls, offsides: t.offsides, saves: t.saves, yellow_cards: t.yellow, red_cards: t.red,
      pk_goals: t.pkGoals, pk_attempts: t.pkAttempts, gk_minutes: t.gkMinutes, gk_goals_allowed: t.gkGoalsAllowed, gk_saves: t.gkSaves,
      shutout: oppGoals == null ? null : oppGoals === 0, period_lines: t.periodLines.length ? t.periodLines : null,
    });
    const cands = w.candidates.get(programId) ?? [];
    const sumGoals = team.players.reduce((a, p) => a + (p.goals ?? 0), 0);
    if (team.score != null && team.players.length && sumGoals !== team.score) problems.push(`${team.name}: player goals ${sumGoals} != score ${team.score}`);
    for (const p of team.players) {
      let psId: string | null = null;
      const m = matchStatLine(p, cands);
      if (m) psId = m.playerSeasonId;
      else if (w.createMissing && !w.provisional && (p.firstName || p.lastName)) {
        psId = await createBoxscoreOnlyPlayer(db, programId, w.season, p);
        cands.push({ playerSeasonId: psId, nameKey: nameKey(p.firstName, p.lastName), firstName: p.firstName, lastName: p.lastName, jersey: p.jersey });
        createdPlayers += 1;
      } else unmatched += 1;
      playerRows.push({
        game_id: gameId, program_id: programId, source, source_key: p.sourceKey, player_season_id: psId,
        first_name: p.firstName, last_name: p.lastName, jersey: p.jersey, position: p.position, starter: p.starter, participated: p.participated,
        minutes: p.minutes, goals: p.goals, assists: p.assists, points: p.points, shots: p.shots, shots_on_goal: p.sog, shots_off_target: p.shotsOffTarget,
        pk_goals: p.pkGoals, pk_attempts: p.pkAttempts, fouls: p.fouls, yellow_cards: p.yellow, red_cards: p.red, green_cards: p.green,
        corners: p.corners, offsides: p.offsides, is_goalie: p.isGoalie, goals_allowed: p.goalsAllowed, saves: p.saves, gk_minutes: p.gkMinutes,
        gwg: p.gwg, unassisted_goals: p.unassistedGoals, first_goals: p.firstGoals, ot_goals: p.otGoals, empty_net_goals: p.emptyNetGoals,
        tying_goals: p.tyingGoals, shootout_goals: p.shootoutGoals, hat_trick: p.hatTrick,
      });
    }
  }
  // Two lines can share a source key (blank names, duplicate jersey numbers): keep the one with more minutes.
  const byKey = new Map<string, Record<string, unknown>>();
  for (const r of playerRows) { const k = `${r.program_id}|${r.source_key}`; const prev = byKey.get(k); if (!prev || Number(r.minutes ?? 0) > Number(prev.minutes ?? 0)) byKey.set(k, r); }
  if (byKey.size !== playerRows.length) problems.push(`${playerRows.length - byKey.size} duplicate player keys collapsed`);
  if (w.replace) {
    await db.from('college_game_team_stats').delete().eq('game_id', gameId).eq('source', source);
    await db.from('college_game_player_stats').delete().eq('game_id', gameId).eq('source', source);
  }
  if (teamRows.length) await upsertChunked(db, 'college_game_team_stats', teamRows, { onConflict: 'game_id,program_id,source' });
  if (byKey.size) await upsertChunked(db, 'college_game_player_stats', [...byKey.values()], { onConflict: 'game_id,program_id,source,source_key' });
  // Lines this source wrote before that the box score no longer has go: a game first given the wrong box score kept
  // that game's players beside the right ones after the refetch (Salisbury 5-0 Regent, 2026-10-24: 15 women's lines
  // on the men's game). Only for a final write with both teams known, so a partial read never thins a good set.
  if (!w.provisional && byKey.size && w.homeProgramId && w.awayProgramId) {
    const existing = await selectAll<{ program_id: string; source_key: string }>(db, 'college_game_player_stats', 'program_id,source_key', (q) => q.eq('game_id', gameId).eq('source', source));
    const stale = existing.filter((r) => !byKey.has(`${r.program_id}|${r.source_key}`));
    for (const pid of new Set(stale.map((r) => r.program_id))) {
      const keys = stale.filter((r) => r.program_id === pid).map((r) => r.source_key);
      for (let i = 0; i < keys.length; i += 100) await db.from('college_game_player_stats').delete().eq('game_id', gameId).eq('source', source).eq('program_id', pid).in('source_key', keys.slice(i, i + 100));
    }
    if (stale.length) problems.push(`${stale.length} stale player lines removed`);
  }

  // events: replace the set for this game+source
  const nameIndex = new Map<string, string>(); // "programId|nameKey" → player_season_id
  for (const [pid, cands] of w.candidates) for (const c of cands) nameIndex.set(`${pid}|${c.nameKey}`, c.playerSeasonId);
  const sideProgram = (side: 'home' | 'away' | null) => side === 'home' ? w.homeProgramId : side === 'away' ? w.awayProgramId : null;
  const lookup = (side: 'home' | 'away' | null, raw: string | null) => {
    const pid = sideProgram(side); if (!pid || !raw) return null;
    const { firstName, lastName } = splitName(raw);
    return nameIndex.get(`${pid}|${nameKey(firstName, lastName)}`) ?? null;
  };
  await db.from('college_game_events').delete().eq('game_id', gameId).eq('source', source);
  const seen = new Set<string>();
  const eventRows = box.events.filter((e) => { const k = `${e.period}|${e.seq}`; if (seen.has(k)) return false; seen.add(k); return true; }).map((e) => ({
    game_id: gameId, source, period: e.period, clock: e.clock, clock_seconds: e.clockSeconds, seq: e.seq, program_id: sideProgram(e.side), event_type: e.type,
    player_season_id: lookup(e.side, e.playerNameRaw), player_name_raw: e.playerNameRaw, assist_player_season_id: lookup(e.side, e.assistNameRaw), assist_name_raw: e.assistNameRaw,
    home_score: e.homeScore, away_score: e.awayScore, play_text: e.text.slice(0, 500),
  }));
  if (eventRows.length) await upsertChunked(db, 'college_game_events', eventRows, { onConflict: 'game_id,source,period,seq' });
  await db.from('college_game_raw').upsert({ game_id: gameId, source, payload: stripRaw(box), fetched_at: new Date().toISOString() }, { onConflict: 'game_id,source' });

  await updateGame(db, gameId, boxScoreHeaderPatch(box, source, { provisional: w.provisional }));

  const valid = teamRows.length === 2 && problems.length === 0 && box.status === 'final';
  return { teamRows: teamRows.length, playerRows: playerRows.length, events: eventRows.length, unmatched, createdPlayers, valid, problems };
}

function stripRaw(box: BoxScore): unknown {
  // Canonical payload minus nothing: it is already normalised and small (< 100 KB).
  return box;
}

export async function setSourceOfTruth(db: Db, gameId: string, source: 'site' | 'ncaa' | null): Promise<void> {
  await updateGame(db, gameId, { source_of_truth: source });
}

export async function refreshAggregates(db: Db, season: number, programId: string | null = null): Promise<unknown> {
  const { data, error } = await db.rpc('college_refresh_season_aggregates', { p_season: season, p_program: programId });
  if (error) throw new Error(`refresh aggregates: ${error.message}`);
  // PPG and PPS (migration 176): each player's share of his team's results, from the same truth-source lines.
  const rp = await db.rpc('college_refresh_result_points', { p_season: season, p_program: programId });
  if (rp.error) throw new Error(`refresh result points: ${rp.error.message}`);
  return data;
}

/**
 * Swap a game's home/away orientation (program ids, names, scores). Every stat row, event and raw payload of the
 * game is deleted and the game is marked for a fresh site and NCAA.com fetch: box scores written under the wrong
 * orientation attributed each side's lines to the other program. Returns false when the flip would clash with an
 * existing fixture row.
 */
export async function reorientGame(db: Db, game: GameRow): Promise<boolean> {
  const patch = { home_program_id: game.away_program_id, away_program_id: game.home_program_id, home_name: game.away_name, away_name: game.home_name,
    home_score: game.away_score, away_score: game.home_score, site_fetched_at: null, ncaa_fetched_at: null, source_of_truth: null, detail_attempts: 0 };
  const { error } = await db.from('college_games').update(patch).eq('id', game.id);
  if (error) { log.warn({ id: game.id, err: error.message }, 'reorient game failed'); return false; }
  for (const t of ['college_game_team_stats', 'college_game_player_stats', 'college_game_events', 'college_game_raw']) {
    const { error: e } = await db.from(t).delete().eq('game_id', game.id);
    if (e) log.warn({ t, id: game.id, err: e.message }, 'reorient cleanup failed');
  }
  Object.assign(game, patch);
  return true;
}

// ---------- schedule → games ----------
/** "Team A vs. Team B" as an opponent name: a game between two other teams, copied from a tournament page. */
export const isOthersFixture = (opponentName: string): boolean => /\S\s+vs?\.?\s+\S/i.test(opponentName);

/**
 * The status a school's schedule entry may set on a stored game, or null for no change. A school that has not
 * posted a result yet says "scheduled", which is no information: it must never undo a final, live or postponed
 * game another source (the opponent's site, NCAA.com) already recorded. Postponed/cancelled never override a score.
 */
/** True when a game on this date (YYYY-MM-DD) can be live now: today in the US, give or take a day. */
export function liveDateOk(date: string, now = Date.now()): boolean {
  const d = Date.parse(`${date.slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(d) && Math.abs(d - now) <= 36 * 3600_000;
}

export function scheduleStatusPatch(game: Pick<GameRow, 'status' | 'home_score' | 'away_score'>, entry: string | null, entryHasScore: boolean): string | null {
  if (!entry || entry === game.status || game.status === 'final') return null;
  if (entry === 'scheduled') return null;
  if ((entry === 'postponed' || entry === 'cancelled') && (game.home_score != null || entryHasScore)) return null;
  return entry;
}
export interface ScheduleWriteInput {
  programId: string; season: number; gender: Gender; division: Division | null; host: string;
  entries: ScheduleEntry[];
  resolveOpponent: (name: string) => Promise<string | null>;
  existing: GameRow[];
}

/** Where a game is shown, from a school's schedule: the home school's listing wins over the away school's, and
 *  either over NCAA.com's; a later read of the same school replaces its own earlier one. */
const BROADCAST_RANK: Record<string, number> = { home: 3, away: 2, ncaa: 1 };
function broadcastPatch(game: GameRow | null, e: ScheduleEntry, isHome: boolean): Record<string, unknown> {
  if (!e.broadcast && !e.watchUrl) return {};
  const src = isHome ? 'home' : 'away';
  if (game?.broadcast_source && (BROADCAST_RANK[game.broadcast_source] ?? 0) > BROADCAST_RANK[src]!) return {};
  return { broadcast: e.broadcast ?? game?.broadcast ?? null, watch_url: e.watchUrl ?? game?.watch_url ?? null, broadcast_source: src };
}

export async function writeSchedule(db: Db, input: ScheduleWriteInput): Promise<{ created: number; updated: number; unresolvedOpponents: string[]; gameIds: Map<string, string> }> {
  let created = 0, updated = 0;
  const unresolved: string[] = [];
  const gameIds = new Map<string, string>(); // entry boxScoreUrl|date → game id
  const { findGame } = await import('../identity/gameMatch.js');
  for (const e of input.entries) {
    if (e.isExhibition) continue;
    // A multi-team event page lists other teams' games ("Stanislaus State vs. Concordia Irvine"): not this program's.
    if (isOthersFixture(e.opponentName)) continue;
    const oppId = await input.resolveOpponent(e.opponentName);
    // A program cannot play itself: an intrasquad or alumni game, or a name that resolved back to the school.
    if (oppId === input.programId) continue;
    if (!oppId) unresolved.push(e.opponentName);
    const isHome = e.homeAway === 'H';
    const home = isHome ? input.programId : oppId;
    const away = isHome ? oppId : input.programId;
    let game = oppId ? findGame(input.existing, e.date, input.programId, oppId) : null;
    // Opponent resolved, but the program's only NCAA-linked game that day is against someone else with this exact
    // result: the schedule name matched the wrong school ("Charleston" → Charleston (WV) instead of College of Charleston).
    if (!game && oppId && e.result) {
      const linked = input.existing.filter((g) => g.game_date === e.date && g.ncaa_contest_id && (g.home_program_id === input.programId || g.away_program_id === input.programId));
      if (linked.length === 1) {
        const x = linked[0]!;
        const [f, a] = x.home_program_id === input.programId ? [x.home_score, x.away_score] : [x.away_score, x.home_score];
        if (f === e.result.teamScore && a === e.result.opponentScore) game = x;
      }
    }
    // Opponent unresolved (promo text, unknown school): the program's only game that day is this fixture.
    if (!game && !oppId) {
      const sameDay = input.existing.filter((g) => g.game_date === e.date && (g.home_program_id === input.programId || g.away_program_id === input.programId));
      const ours = (g: GameRow) => (g.home_program_id === input.programId ? [g.home_score, g.away_score] : [g.away_score, g.home_score]);
      if (sameDay.length === 1) {
        const [f, a] = ours(sameDay[0]!);
        if (!e.result || f == null || (f === e.result.teamScore && a === e.result.opponentScore)) game = sameDay[0]!;
      }
    }
    // A row created earlier for this fixture while the opponent was still unresolved (one side null): adopt it.
    if (!game) {
      const orphan = input.existing.find((g) => g.game_date === e.date && (isHome ? g.home_program_id === input.programId && g.away_program_id == null : g.away_program_id === input.programId && g.home_program_id == null));
      if (orphan) { game = orphan; if (oppId) { await updateGame(db, orphan.id, isHome ? { away_program_id: oppId } : { home_program_id: oppId }); if (isHome) orphan.away_program_id = oppId; else orphan.home_program_id = oppId; } }
    }
    // A school site can show "Live" (a live-stats link, a status word) on a game days away: a game is live only on
    // its own date (a day either side for time zones), else it is still scheduled.
    const status = e.state === 'final' ? 'final' : e.state === 'live' && !liveDateOk(e.date) ? 'scheduled' : e.state;
    const refs = { [input.host]: e.boxScoreUrl ?? '' };
    const homeScore = e.result ? (isHome ? e.result.teamScore : e.result.opponentScore) : null;
    const awayScore = e.result ? (isHome ? e.result.opponentScore : e.result.teamScore) : null;
    // Where it is played, from the schedule; a box score's venue (written later) is the better source and is kept.
    const venue = parseVenue(e.location, e.facility);
    const venueCity = cityLabel(venue);
    if (game) {
      const patch: Record<string, unknown> = { site_game_refs: { ...(game.site_game_refs ?? {}), ...(e.boxScoreUrl ? refs : {}) } };
      if (!game.venue_name && venue.name) patch.venue_name = venue.name;
      if (venueCity && (!game.venue_city || (!/,/.test(game.venue_city) && /,/.test(venueCity)))) patch.venue_city = venueCity;
      const next = scheduleStatusPatch(game, status ?? null, homeScore != null);
      if (next) patch.status = next;
      if (game.home_score == null && homeScore != null) { patch.home_score = homeScore; patch.away_score = awayScore; }
      if (e.result?.forfeit && !game.forfeit) patch.forfeit = true;
      if (e.homeAway === 'N') patch.neutral_site = true;
      if (e.attendance != null) patch.attendance = e.attendance;
      Object.assign(patch, broadcastPatch(game, e, isHome));
      await updateGame(db, game.id, patch);
      // The same list serves every program in the run: the other school's schedule must see this write.
      Object.assign(game, patch);
      updated += 1;
    } else {
      game = await insertGame(db, {
        season: input.season, game_date: e.date, gender: input.gender, division: input.division,
        home_program_id: home, away_program_id: away, home_name: isHome ? null : e.opponentName, away_name: isHome ? e.opponentName : null,
        home_score: homeScore, away_score: awayScore, status: status ?? 'scheduled', neutral_site: e.homeAway === 'N', forfeit: !!e.result?.forfeit,
        tournament: e.tournament, attendance: e.attendance, site_game_refs: e.boxScoreUrl ? refs : {},
        venue_name: venue.name, venue_city: venueCity,
        ...broadcastPatch(null, e, isHome),
      });
      input.existing.push(game);
      created += 1;
    }
    gameIds.set(`${e.boxScoreUrl ?? ''}|${e.date}`, game.id);
  }
  return { created, updated, unresolvedOpponents: [...new Set(unresolved)], gameIds };
}

/**
 * A game's player lines whose identity belongs to the other side's program (lines matched while the fixture's sides
 * were the wrong way round): each is matched again against its own program's roster by name and jersey, or given a
 * box-score-only identity there; the old box-score-only identities left without a game are removed.
 */
export async function relinkGamePlayers(db: Db, gameId: string, season: number): Promise<{ relinked: number; created: number; removed: number }> {
  const lines = await selectAll<any>(db, 'college_game_player_stats', 'program_id,source,source_key,player_season_id,first_name,last_name,jersey,position,college_player_seasons(program_id,source)', (q) => q.eq('game_id', gameId).not('player_season_id', 'is', null));
  const wrong = lines.filter((l) => l.college_player_seasons && l.college_player_seasons.program_id !== l.program_id);
  if (!wrong.length) return { relinked: 0, created: 0, removed: 0 };
  const rosters = new Map<string, StatLineCandidate[]>();
  const old = new Map<string, string>(); // old player_season_id -> its source
  let relinked = 0, created = 0, removed = 0;
  for (const l of wrong) {
    if (!rosters.has(l.program_id)) rosters.set(l.program_id, (await statLineCandidates(db, l.program_id, season)).filter((c) => c.playerSeasonId !== l.player_season_id));
    const line: PlayerStatLine = { ...emptyLine(l.source_key, l.first_name ?? '', l.last_name ?? ''), jersey: l.jersey, position: l.position };
    const m = matchStatLine(line, rosters.get(l.program_id)!);
    let next = m?.playerSeasonId ?? null;
    if (!next) { next = await createBoxscoreOnlyPlayer(db, l.program_id, season, line); created += 1; rosters.get(l.program_id)!.push({ playerSeasonId: next, nameKey: nameKey(line.firstName, line.lastName), firstName: line.firstName, lastName: line.lastName, jersey: line.jersey }); }
    const { error } = await db.from('college_game_player_stats').update({ player_season_id: next }).eq('game_id', gameId).eq('program_id', l.program_id).eq('source', l.source).eq('source_key', l.source_key);
    if (error) throw new Error(`relink line ${l.source_key}: ${error.message}`);
    // Events credit players by identity too.
    await db.from('college_game_events').update({ player_season_id: next }).eq('game_id', gameId).eq('player_season_id', l.player_season_id);
    await db.from('college_game_events').update({ assist_player_season_id: next }).eq('game_id', gameId).eq('assist_player_season_id', l.player_season_id);
    old.set(l.player_season_id, l.college_player_seasons.source);
    relinked += 1;
  }
  for (const [id, source] of old) {
    if (source !== 'boxscore_only') continue;
    const { count } = await db.from('college_game_player_stats').select('game_id', { count: 'exact', head: true }).eq('player_season_id', id);
    if (count) continue;
    const { data: ps } = await db.from('college_player_seasons').select('player_id').eq('id', id).maybeSingle();
    await db.from('college_player_season_stats').delete().eq('player_season_id', id);
    await db.from('college_site_season_stats').delete().eq('player_season_id', id);
    await db.from('college_player_honors').delete().eq('player_season_id', id);
    const del = await db.from('college_player_seasons').delete().eq('id', id);
    if (del.error) { log.warn({ id, err: del.error.message }, 'relink: old identity kept'); continue; }
    if (ps?.player_id) { const { count: left } = await db.from('college_player_seasons').select('id', { count: 'exact', head: true }).eq('player_id', ps.player_id); if (!left) await db.from('college_players').delete().eq('id', ps.player_id); }
    removed += 1;
  }
  return { relinked, created, removed };
}

export interface UnlinkedResult { lines: number; relinked: number; noMatch: number; clash: number; programs: string[] }

/**
 * Player lines of the game's truth source with no roster identity, matched again by name and jersey against the
 * program's roster. A line loses its identity when the roster row it pointed at is deleted (the foreign key sets it
 * to null), and nothing re-reads a final game, so 77 players of 2026 had minutes and goals that belonged to nobody
 * (2026-12-23). A line is left alone when nobody matches (bench players who left the team: pruneRoster), or when the
 * match already has another line in that game.
 */
export async function relinkUnlinkedLines(db: Db, season: number, opts: { dryRun?: boolean } = {}): Promise<UnlinkedResult> {
  const cols = 'game_id,program_id,source,source_key,player_season_id,first_name,last_name,jersey,position';
  // By the index on player_season_id: a few thousand rows over all seasons, not a walk through every game.
  const nulls = await selectAll<any>(db, 'college_game_player_stats', cols, (q) => q.is('player_season_id', null));
  const ids = [...new Set(nulls.map((l) => l.game_id as string))];
  const truth = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 100) {
    for (const g of await selectAll<{ id: string; source_of_truth: string | null }>(db, 'college_games', 'id,source_of_truth', (q) => q.in('id', ids.slice(i, i + 100)).eq('season', season).eq('status', 'final'))) truth.set(g.id, g.source_of_truth);
  }
  const open = nulls.filter((l) => l.source === truth.get(l.game_id) && (l.first_name || l.last_name));
  const out: UnlinkedResult = { lines: open.length, relinked: 0, noMatch: 0, clash: 0, programs: [] };
  const taken = new Set<string>(); // game|source|identity already on a line
  const affected = [...new Set(open.map((l) => l.game_id as string))];
  for (let i = 0; i < affected.length; i += 100) {
    for (const l of await selectAll<any>(db, 'college_game_player_stats', cols, (q) => q.in('game_id', affected.slice(i, i + 100)).not('player_season_id', 'is', null))) taken.add(`${l.game_id}|${l.source}|${l.player_season_id}`);
  }
  const rosters = new Map<string, StatLineCandidate[]>();
  const touched = new Set<string>();
  for (const l of open) {
    if (!rosters.has(l.program_id)) rosters.set(l.program_id, await statLineCandidates(db, l.program_id, season));
    const m = matchStatLine({ ...emptyLine(l.source_key, l.first_name ?? '', l.last_name ?? ''), jersey: l.jersey, position: l.position }, rosters.get(l.program_id)!);
    if (!m) { out.noMatch += 1; continue; }
    const key = `${l.game_id}|${l.source}|${m.playerSeasonId}`;
    if (taken.has(key)) { out.clash += 1; continue; }
    if (!opts.dryRun) {
      const { error } = await db.from('college_game_player_stats').update({ player_season_id: m.playerSeasonId })
        .eq('game_id', l.game_id).eq('program_id', l.program_id).eq('source', l.source).eq('source_key', l.source_key).is('player_season_id', null);
      if (error) throw new Error(`relink unlinked line ${l.source_key}: ${error.message}`);
    }
    taken.add(key); touched.add(l.program_id); out.relinked += 1;
  }
  out.programs = [...touched];
  return out;
}

/**
 * After a roster sync: box-score-only identities created earlier for this program-season (e.g. from an
 * NCAA.com game fetched before the roster existed, or NCAA-style full legal names) are re-matched against
 * the roster; matches have their game lines repointed and the placeholder identity removed.
 */
export async function mergeBoxscoreOnly(db: Db, programId: string, season: number): Promise<{ merged: number; kept: number }> {
  const rows = await selectAll<any>(db, 'college_player_seasons', 'id,player_id,jersey,source,college_players!inner(first_name,last_name,name_key)', (q) => q.eq('program_id', programId).eq('season', season));
  const roster: StatLineCandidate[] = rows.filter((r) => r.source !== 'boxscore_only').map((r) => ({ playerSeasonId: r.id, nameKey: r.college_players.name_key, firstName: r.college_players.first_name, lastName: r.college_players.last_name, jersey: r.jersey }));
  let merged = 0, kept = 0;
  for (const o of rows.filter((r) => r.source === 'boxscore_only')) {
    const line = { ...emptyLine(o.id, o.college_players.first_name, o.college_players.last_name), jersey: o.jersey };
    const m = matchStatLine(line, roster);
    if (!m) { kept += 1; continue; }
    const tables: [string, string][] = [['college_game_player_stats', 'player_season_id'], ['college_game_events', 'player_season_id'], ['college_game_events', 'assist_player_season_id'], ['college_player_honors', 'player_season_id']];
    for (const [t, col] of tables) { const { error } = await db.from(t).update({ [col]: m.playerSeasonId }).eq(col, o.id); if (error) log.warn({ t, err: error.message }, 'merge repoint failed'); }
    // Two lines for the same game/program/source may now collide on the PK only via source_key, which differs; fine.
    await db.from('college_player_season_stats').delete().eq('player_season_id', o.id);
    await db.from('college_site_season_stats').delete().eq('player_season_id', o.id);
    await db.from('college_player_seasons').delete().eq('id', o.id);
    const { count } = await db.from('college_player_seasons').select('id', { count: 'exact', head: true }).eq('player_id', o.player_id);
    if (!count) await db.from('college_players').delete().eq('id', o.player_id);
    merged += 1;
  }
  return { merged, kept };
}
