import { typicalDates } from '../college/calendar.js';
import { isUsScene } from '../sources/apiFootball/leagues.js';
import { isMinor } from '../pro/minor.js';
import { hotlinkable } from '../normalize/headshots.js';
import { hasLookPhoto, loadTeamLooks } from './pro/photoLooks.js';
// stat-audit: how well our numbers agree with independent references, every day, kept in stat_audit_runs (the console
// Quality tab shows the latest and the trend; the hub is told when a rate drops below its target).
//   College players: each NCAA.com individual leaderboard (goals, assists, points, saves, shutouts, game-winning goals,
//     keeper minutes, GAA, save %) against our season stats. NCAA.com is a day or two behind, so a player whose team
//     played in the two days before the list is left out, and so is a team NCAA.com's own record is still short on.
//   College teams: NCAA.com's team leaderboards (scoring, goals against, corners and fouls a game, W-L-T %).
//   Pro: in the US leagues' current seasons, the provider's season goals, assists and minutes against the sum of its
//     match lines, and goals against American Soccer Analysis.
//   Conferences: every D1/D2 NCAA team has one, and no conference lost over a quarter of last season's teams (a job
//     once erased 169 teams' conferences and nothing noticed, 2026-10).
import { registerJob, type JobContext } from './runner.js';
import { kvGet, selectAll, selectIn, type Db } from '../db/client.js';
import { POSTSEASON_KEY } from './classifyPostseason.js';
import { currentSeason } from './seasons.js';
import { ncaaNextSlot } from '../college/bracket.js';

export interface AuditRow { area: 'college' | 'pro' | 'intl'; check_key: string; label: string; compared: number; agree: number; rate: number; target: number | null; worst: unknown[] }

/** Exact for counts, a small tolerance for rates; keeper minutes within 5. */
export const agreeWithin = (label: string) => (label === 'Goals Against Average' || label === 'Team Goals Against Average' ? 0.011 : label === 'Save Pct' ? 0.0015 : label === 'Goalie Minutes Played' ? 5.5 : /Per Game|Scoring Offense|Percentage/.test(label) ? 0.011 : 0.5);

const PLAYER: Record<string, { col: string; target: number }> = {
  'Total Goals': { col: 'goals', target: 0.95 }, 'Total Assists': { col: 'assists', target: 0.88 }, 'Total Points': { col: 'points', target: 0.88 },
  'Total Saves': { col: 'saves', target: 0.85 }, 'Shutouts': { col: 'shutouts', target: 0.85 }, 'Game-Winning Goals': { col: 'gwg', target: 0.8 },
  'Goalie Minutes Played': { col: 'gk_minutes', target: 0.85 }, 'Goals Against Average': { col: 'gaa', target: 0.85 }, 'Save Pct': { col: 'save_pct', target: 0.8 },
};
const TEAM: Record<string, { value: (t: any) => number | null; target: number }> = {
  'Scoring Offense': { value: (t) => t.gf_pg, target: 0.8 },
  // NCAA.com's team GAA is goals against per 90 minutes played, not per game (overtime games run 110).
  'Team Goals Against Average': { value: (t) => (t.minutes ? Math.round((t.ga * 90 * 1000) / t.minutes) / 1000 : t.ga_pg), target: 0.8 },
  'Corner Kicks Per Game': { value: (t) => t.corners_pg, target: 0.7 },
  'Fouls Per Game': { value: (t) => (t.gp ? t.fouls / t.gp : null), target: 0.7 },
  'Won-Lost-Tied Percentage': { value: (t) => (t.gp ? (t.w + 0.5 * t.t) / t.gp : null), target: 0.8 },
};

/** Rows that played in the two days before `asOf` (NCAA.com has not caught up with them). */
async function busyPrograms(db: Db, season: number, asOf: string): Promise<Set<string>> {
  const from = new Date(Date.parse(`${asOf}T12:00:00Z`) - 2 * 86400_000).toISOString().slice(0, 10);
  const games = await selectAll<any>(db, 'college_games', 'home_program_id,away_program_id', (q) => q.eq('season', season).eq('status', 'final').gte('game_date', from).order('id'));
  return new Set(games.flatMap((g) => [g.home_program_id, g.away_program_id]).filter(Boolean));
}

/** NCAA.com pads some lists with rows that have no value (243 of the women's D3 assists list, 2026-11-24). Counted as
 *  zeros they made assists look 65% right when 82% were. */
export const hasValue = (r: { value: unknown }): boolean => r.value != null && r.value !== '' && Number.isFinite(Number(r.value));

/** Minutes each team has played in its finals: 90 a game, 110 when it went to overtime. */
async function teamMinutes(db: Db, season: number): Promise<Map<string, number>> {
  const games = await selectAll<any>(db, 'college_games', 'home_program_id,away_program_id,overtime,forfeit', (q) => q.eq('season', season).eq('status', 'final').not('home_score', 'is', null).order('id'));
  const out = new Map<string, number>();
  for (const g of games) { if (g.forfeit) continue; for (const pid of [g.home_program_id, g.away_program_id]) if (pid) out.set(pid, (out.get(pid) ?? 0) + (g.overtime ? 110 : 90)); }
  return out;
}

export function summarize(pairs: { ours: number | null; theirs: number; who: string }[], tol: number) {
  const agree = pairs.filter((p) => p.ours != null && Math.abs(p.ours - p.theirs) < tol).length;
  const worst = pairs.filter((p) => p.ours == null || Math.abs(p.ours - p.theirs) >= tol)
    .sort((a, b) => Math.abs((b.ours ?? 0) - b.theirs) - Math.abs((a.ours ?? 0) - a.theirs)).slice(0, 15)
    .map((p) => ({ who: p.who, ours: p.ours, theirs: p.theirs }));
  return { compared: pairs.length, agree, rate: pairs.length ? Math.round((agree / pairs.length) * 1000) / 1000 : 0, worst };
}

async function collegeChecks(db: Db, season: number): Promise<AuditRow[]> {
  const out: AuditRow[] = [];
  const lists = await selectAll<any>(db, 'college_rankings', 'label,program_id,player_season_id,subject_name,value,week_of', (q) => q.eq('season', season).like('poll', 'ncaa:%').in('label', [...Object.keys(PLAYER), ...Object.keys(TEAM)]).order('week_of', { ascending: false }).order('id'));
  if (!lists.length) return out;
  const asOf = String(lists[0].week_of).slice(0, 10);
  const busy = await busyPrograms(db, season, asOf);
  // NCAA.com never caught up with some teams: its own record for them counts fewer games than ours and every result
  // it lists is in ours (the standings check's ncaa_record_lag; 281 teams in 2026, most a single last game their
  // school never posted). Their leaderboard lines are a game short, so they say nothing about our numbers.
  for (const c of await selectAll<any>(db, 'college_standings_checks', 'program_id', (q) => q.eq('season', season).eq('field', 'ncaa_record_lag').order('program_id'))) busy.add(c.program_id);
  // Latest value per subject and list.
  const latest = new Map<string, any>();
  for (const r of lists) { const k = `${r.label}|${r.player_season_id ?? r.program_id}`; if (!latest.has(k)) latest.set(k, r); }
  const rows = [...latest.values()];
  const psIds = [...new Set(rows.map((r) => r.player_season_id).filter(Boolean))] as string[];
  const [stats, seasons] = await Promise.all([
    psIds.length ? selectIn<any>(db, 'college_player_season_stats', 'player_season_id,goals,assists,points,saves,shutouts,gwg,gk_minutes,gaa,save_pct', 'player_season_id', psIds) : [],
    psIds.length ? selectIn<any>(db, 'college_player_seasons', 'id,program_id', 'id', psIds) : [],
  ]);
  const st = new Map(stats.map((s) => [s.player_season_id, s])); const prog = new Map(seasons.map((s) => [s.id, s.program_id]));
  for (const [label, def] of Object.entries(PLAYER)) {
    const pairs = rows.filter((r) => r.label === label && r.player_season_id && hasValue(r) && !busy.has(prog.get(r.player_season_id)))
      .map((r) => ({ ours: st.get(r.player_season_id)?.[def.col] == null ? null : Number(st.get(r.player_season_id)[def.col]), theirs: Number(r.value), who: String(r.subject_name ?? r.player_season_id) }));
    if (pairs.length) out.push({ area: 'college', check_key: `ncaa:${label}`, label: `Players: ${label} vs NCAA.com`, target: def.target, ...summarize(pairs, agreeWithin(label)) });
  }
  const progIds = [...new Set(rows.filter((r) => !r.player_season_id && r.program_id).map((r) => r.program_id))] as string[];
  const teams = new Map((progIds.length ? await selectIn<any>(db, 'college_team_season_stats', 'program_id,gp,w,t,ga,gf_pg,ga_pg,corners_pg,fouls', 'program_id', progIds, (q) => q.eq('season', season)) : []).map((t) => [t.program_id, t]));
  const minutes = progIds.length ? await teamMinutes(db, season) : new Map<string, number>();
  for (const [label, def] of Object.entries(TEAM)) {
    const pairs = rows.filter((r) => r.label === label && !r.player_season_id && r.program_id && hasValue(r) && !busy.has(r.program_id))
      .map((r) => { const t = teams.get(r.program_id); return { ours: t ? def.value({ ...t, minutes: minutes.get(r.program_id) ?? null }) : null, theirs: Number(r.value), who: String(r.subject_name ?? r.program_id) }; });
    if (pairs.length) out.push({ area: 'college', check_key: `ncaa-team:${label}`, label: `Teams: ${label} vs NCAA.com`, target: def.target, ...summarize(pairs, agreeWithin(label)) });
  }
  return out;
}

/**
 * Leagues left out of the pro headshot targets (Evan, 2026-12-08): none has photos on a source we may use. Amateur or
 * lapsed with no club roster pages (USL League Two, NISA, WPSL, NPSL); MLS Next Pro's rosters live on the league's own
 * site (off limits) apart from the few on MLS club sites. The 2025 FIFA Club World Cup and its play-in (played in the
 * US, so part of the US scene) are foreign clubs' squads with the provider's 150 px photos (added the same day).
 * Their players still get a photo when one exists. The labels
 * below name every league in this list, so the Quality tab and Home always say what is not counted.
 */
export const PHOTO_TARGET_SKIP: ReadonlyMap<number, string> = new Map([
  [909, 'MLS Next Pro'],
  [256, 'USL League Two'],
  [523, 'NISA'],
  [1116, 'WPSL'],
  [1118, 'NPSL'],
  [15, 'FIFA Club World Cup'],
  [1186, 'Club World Cup play-in'],
]);
export const PHOTO_SKIP_NOTE = `not counted: ${[...PHOTO_TARGET_SKIP.values()].join(', ')}`;

/** Headshots and rosters (2026-12): every player we show should have a real photo, and every program a roster this season. */
async function photoChecks(db: Db, season: number): Promise<AuditRow[]> {
  const out: AuditRow[] = [];
  // College: D1 programs on a site we crawl (Sidearm, WMT; site ok) with a roster read this season, and the share of
  // this season's roster lines with a headshot.
  const [ps, progs] = await Promise.all([
    selectAll<any>(db, 'college_program_seasons', 'program_id,roster_synced_at,ncaa_member', (q) => q.eq('season', season).eq('division', 'd1').eq('ncaa_member', true).order('program_id')),
    selectAll<any>(db, 'college_programs', 'id,name,gender,site_status,college_schools(site_platform)', (q) => q.order('id')),
  ]);
  const crawlable = new Map(progs.filter((p) => p.site_status === 'ok' && ['sidearm', 'wmt'].includes(String(p.college_schools?.site_platform ?? '').toLowerCase())).map((p) => [p.id, p]));
  const rosterable = ps.filter((r) => crawlable.has(r.program_id));
  const synced = rosterable.filter((r) => r.roster_synced_at && String(r.roster_synced_at) >= `${season}-07-01`);
  if (rosterable.length) out.push({ area: 'college', check_key: 'roster:college:synced', label: 'Rosters: D1 programs on a crawlable site with a roster read this season', target: 0.9, compared: rosterable.length, agree: synced.length,
    rate: Math.round((synced.length / rosterable.length) * 1000) / 1000, worst: rosterable.filter((r) => !synced.includes(r)).slice(0, 20).map((r) => ({ who: `${crawlable.get(r.program_id)?.name} (${crawlable.get(r.program_id)?.gender})`, ours: 0, theirs: 1 })) });
  const lines = await selectAll<any>(db, 'college_player_seasons', 'program_id,headshot_url,college_players(photo_url)', (q) => q.eq('season', season).order('id'));
  const d1 = new Set(ps.map((r) => r.program_id));
  const shown = lines.filter((l) => d1.has(l.program_id));
  // A photo counts only when the site can show it: PrestoSports files refuse hotlinks, so they are not photos we have.
  const withPhoto = shown.filter((l) => hotlinkable(l.headshot_url) || hotlinkable(l.college_players?.photo_url));
  if (shown.length) out.push({ area: 'college', check_key: 'photo:college', label: 'Headshots: D1 players this season with a photo we can show', target: 0.85, compared: shown.length, agree: withPhoto.length, rate: Math.round((withPhoto.length / shown.length) * 1000) / 1000, worst: [] });
  // photo:pro's target is 82% (Evan, 2026-12-15; was 85% from 2026-12-08, 90% before): the rest have no allowed source.
  // Pro: the US scene's current squads: a photo that is a face (the silhouette is cleared by pro-photos) and has
  // been checked. Minors are left out (they show initials by rule), and so are the PHOTO_TARGET_SKIP leagues.
  const leagues = (await selectAll<any>(db, 'pro_leagues', 'id,country,current_season', (q) => q.eq('enabled', true).eq('scope', 'club').not('current_season', 'is', null)))
    .filter((l) => isUsScene(l.id, l.country) && !PHOTO_TARGET_SKIP.has(Number(l.id)));
  const teamIds = new Set<number>();
  for (const l of leagues) for (const r of await selectAll<any>(db, 'pro_standings', 'team_id', (q) => q.eq('league_id', l.id).eq('season', l.current_season))) teamIds.add(r.team_id);
  const squads = teamIds.size ? await selectIn<any>(db, 'pro_squads', 'player_id', 'team_id', [...teamIds]) : [];
  const ids = [...new Set(squads.map((s) => s.player_id))];
  const players = ids.length ? await selectIn<any>(db, 'pro_players', 'id,display_name,photo,photo_source,photo_px,photo_checked_at,birth_date', 'id', ids) : [];
  const adults = players.filter((p) => !isMinor(p.birth_date));
  const real = adults.filter((p) => p.photo && p.photo_checked_at);
  if (adults.length) {
    out.push({ area: 'pro', check_key: 'photo:pro', label: `Headshots: US pro-league players with a real photo (checked, not the silhouette; ${PHOTO_SKIP_NOTE})`, target: 0.82, compared: adults.length, agree: real.length, rate: Math.round((real.length / adults.length) * 1000) / 1000,
      worst: adults.filter((p) => !(p.photo && p.photo_checked_at)).slice(0, 20).map((p) => ({ who: String(p.display_name), ours: 0, theirs: 1 })) });
    // photo:pro-good (400 px or more, target 60%) was dropped on 2026-12-19 (Evan: "matching matters more"): the
    // provider's 150 px headshots are the look of every team without a club page.
    // One look per team (Evan, 2026-12-19): of the players with a photo, the share showing their home team's look
    // (club page photos, else the provider's headshots; src/photos/teamLook.ts). Only players that source has a photo
    // of count (Evan, 2026-12-22): someone missing from the club's roster page has no matching photo to show, so a
    // miss here means a photo we hold is not the one on the site.
    const looks = await loadTeamLooks(db);
    const shown = real.map((p) => { const team = looks.home.get(p.id); return { p, look: team != null ? looks.look.get(team) ?? null : null }; }).filter((x) => hasLookPhoto(looks.players.get(x.p.id), x.look));
    const off = shown.filter((x) => (x.p.photo_source ?? 'provider') !== x.look);
    if (shown.length) out.push({ area: 'pro', check_key: 'photo:pro-team-match', label: `Headshots: US pro-league players shown in their team's look, of those with such a photo (${PHOTO_SKIP_NOTE})`, target: 0.9, compared: shown.length, agree: shown.length - off.length,
      rate: Math.round(((shown.length - off.length) / shown.length) * 1000) / 1000, worst: off.slice(0, 20).map((x) => ({ who: `${x.p.display_name} (${x.p.photo_source ?? 'provider'} on a ${x.look} team)`, ours: 0, theirs: 1 })) });
  }
  return out;
}

const PROVIDER_LAG_MS = 24 * 3600_000;

/** The US leagues' current seasons: provider totals against the sum of the provider's own match lines, and goals
 *  against American Soccer Analysis where it covers the league. */
async function proChecks(db: Db): Promise<AuditRow[]> {
  const out: AuditRow[] = [];
  const leagues = await selectAll<any>(db, 'pro_leagues', 'id,name,current_season', (q) => q.eq('enabled', true).eq('scope', 'club').eq('country', 'USA').eq('type', 'league').not('current_season', 'is', null));
  const pairs: Record<string, { ours: number | null; theirs: number; who: string }[]> = { goals: [], assists: [], minutes: [], asa_goals: [] };
  for (const l of leagues) {
    const prov = await selectAll<any>(db, 'pro_player_season_stats', 'player_id,team_id,goals,assists,minutes,computed_at', (q) => q.eq('league_id', l.id).eq('season', l.current_season).eq('source', 'provider'));
    if (!prov.length) continue;
    const fixtures = await selectAll<any>(db, 'pro_fixtures', 'id,kickoff', (q) => q.eq('league_id', l.id).eq('season', l.current_season).eq('status', 'final'));
    const kickoff = new Map(fixtures.map((f) => [f.id, Date.parse(f.kickoff)]));
    const lines = fixtures.length ? await selectIn<any>(db, 'pro_fixture_players', 'fixture_id,player_id,team_id,goals,assists,minutes,from_events', 'fixture_id', fixtures.map((f) => f.id)) : [];
    const byPlayer = new Map<string, any[]>();
    for (const x of lines) { if (x.player_id == null) continue; const k = `${x.player_id}|${x.team_id}`; const a = byPlayer.get(k); if (a) a.push(x); else byPlayer.set(k, [x]); }
    for (const p of prov) {
      // The provider's season totals run about a day behind its match lines (MLS, Nov 2026: 78% agree on minutes counting
      // every final, 95% counting the games played a day or more before the row was refreshed), so only those count.
      const ls = byPlayer.get(`${p.player_id}|${p.team_id}`); if (!ls) continue;
      const cut = p.computed_at ? Date.parse(p.computed_at) - PROVIDER_LAG_MS : Infinity;
      const s = { goals: 0, assists: 0, minutes: 0 };
      for (const x of ls) if ((kickoff.get(x.fixture_id) ?? 0) < cut) { s.goals += x.goals ?? 0; s.assists += x.assists ?? 0; s.minutes += x.minutes ?? 0; }
      const who = `${l.name}: ${p.player_id}`;
      pairs.goals!.push({ ours: s.goals, theirs: p.goals ?? 0, who }); pairs.assists!.push({ ours: s.assists, theirs: p.assists ?? 0, who }); pairs.minutes!.push({ ours: s.minutes, theirs: p.minutes ?? 0, who });
    }
    const asa = await selectAll<any>(db, 'pro_adv_player_seasons', 'player_ext,goals', (q) => q.eq('league_id', l.id).eq('season', l.current_season));
    if (asa.length) {
      const ids = new Map((await selectIn<any>(db, 'pro_source_ids', 'ext_id,pro_id', 'ext_id', [...new Set(asa.map((a) => a.player_ext))], (q) => q.eq('source', 'asa').eq('kind', 'player').eq('rejected', false))).map((r) => [r.ext_id, Number(r.pro_id)]));
      const asaGoals = new Map<number, number>(); for (const a of asa) { const id = ids.get(a.player_ext); if (id != null) asaGoals.set(id, (asaGoals.get(id) ?? 0) + (a.goals ?? 0)); }
      const provGoals = new Map<number, number>(); for (const p of prov) provGoals.set(p.player_id, (provGoals.get(p.player_id) ?? 0) + (p.goals ?? 0));
      for (const [id, g] of provGoals) if (asaGoals.has(id)) pairs.asa_goals!.push({ ours: g, theirs: asaGoals.get(id)!, who: `${l.name}: ${id}` });
    }
  }
  const def: Record<string, [string, number, number]> = { goals: ['Pro US: season goals vs match lines', 0.95, 0.5], assists: ['Pro US: season assists vs match lines', 0.9, 0.5], minutes: ['Pro US: season minutes vs match lines (within 30)', 0.85, 30.5], asa_goals: ['Pro US: season goals vs American Soccer Analysis', 0.9, 0.5] };
  for (const [k, [label, target, tol]] of Object.entries(def)) if (pairs[k]!.length) out.push({ area: 'pro', check_key: `pro-us:${k}`, label, target, ...summarize(pairs[k]!, tol) });
  return out;
}

export interface BracketGame { division: string | null; game_date: string; status: string; bracket_slot: number; home_program_id: string | null; away_program_id: string | null; home_score: number | null; away_score: number | null; shootout_winner: string | null }

/** Pure: in each division's bracket, the winner of a finished game is one of the two teams in the slot it feeds.
 *  D1, D2 and D3 number their slots alike, so each division is its own tree (read as one, 2026-11: 35% "right"). */
export function bracketTree(rows: BracketGame[], side: string): { compared: number; bad: { who: string; ours: unknown; theirs: unknown }[] } {
  const bySlot = new Map(rows.map((r) => [`${r.division}|${r.bracket_slot}`, r]));
  // Where each game feeds, per division: the slot rule, or the next-round game its pair's teams are already in.
  const nextIn = new Map<string, (slot: number) => number>();
  for (const d of new Set(rows.map((r) => r.division))) nextIn.set(String(d), ncaaNextSlot(rows.filter((r) => r.division === d)));
  let compared = 0; const bad: { who: string; ours: unknown; theirs: unknown }[] = [];
  for (const r of rows) {
    const nx = bySlot.get(`${r.division}|${nextIn.get(String(r.division))!(r.bracket_slot)}`);
    if (r.status !== 'final' || r.home_score == null || r.away_score == null || !nx?.home_program_id || !nx?.away_program_id) continue;
    const w = r.home_score > r.away_score ? r.home_program_id : r.away_score > r.home_score ? r.away_program_id : r.shootout_winner;
    compared++;
    if (!w || (w !== nx.home_program_id && w !== nx.away_program_id)) bad.push({ who: `${side} ${String(r.division ?? '').toUpperCase()} slot ${r.bracket_slot} (${r.game_date})`, ours: w, theirs: [nx.home_program_id, nx.away_program_id] });
  }
  return { compared, bad };
}

export interface MemberRow { season: number; program: string; gender: string; division: string; conference: string | null; ncaa_member: boolean | null }

/** Pure: the two conference checks over this season's and last season's program seasons. */
export function conferenceAudit(rows: MemberRow[], season: number): AuditRow[] {
  const side = (g: string) => (g === 'w' ? 'Women' : 'Men');
  const members = rows.filter((r) => r.season === season && r.ncaa_member !== false && (r.division === 'd1' || r.division === 'd2'));
  const missing = members.filter((r) => !r.conference);
  const size = new Map<string, { last: number; now: number }>();
  for (const r of rows) {
    if (!r.conference || r.ncaa_member === false) continue;
    const k = `${side(r.gender)} ${r.conference}`, e = size.get(k) ?? { last: 0, now: 0 };
    if (r.season === season) e.now += 1; else if (r.season === season - 1) e.last += 1;
    size.set(k, e);
  }
  const compared = [...size].filter(([, e]) => e.last >= 4);
  const shrank = compared.filter(([, e]) => e.now < e.last * 0.75).sort((a, b) => (b[1].last - b[1].now) - (a[1].last - a[1].now));
  const rate = (agree: number, n: number) => (n ? Math.round((agree / n) * 1000) / 1000 : 0);
  return [
    { area: 'college', check_key: 'conf:members', label: 'Conferences: D1 and D2 teams with a conference', target: 0.99, compared: members.length, agree: members.length - missing.length,
      rate: rate(members.length - missing.length, members.length), worst: missing.slice(0, 15).map((r) => ({ who: `${side(r.gender)} ${r.division.toUpperCase()}: ${r.program}`, ours: null, theirs: 1 })) },
    { area: 'college', check_key: 'conf:size', label: "Conferences: kept at least 75% of last season's teams", target: 0.95, compared: compared.length, agree: compared.length - shrank.length,
      rate: rate(compared.length - shrank.length, compared.length), worst: shrank.slice(0, 15).map(([who, e]) => ({ who, ours: e.now, theirs: e.last })) },
  ];
}

async function conferenceChecks(db: Db, season: number): Promise<AuditRow[]> {
  const rows = await selectAll<any>(db, 'college_program_seasons', 'program_id,season,division,conference_id,ncaa_member,college_programs(name,gender),college_conferences(short_name,name)', (q) => q.in('season', [season, season - 1]));
  return conferenceAudit(rows.map((r) => ({ season: r.season, program: r.college_programs?.name ?? r.program_id, gender: r.college_programs?.gender ?? 'm', division: r.division,
    conference: r.conference_id ? (r.college_conferences?.short_name ?? r.college_conferences?.name ?? r.conference_id) : null, ncaa_member: r.ncaa_member })), season);
}

/** Tournaments (migration 208): every D1 conference of six or more has its tournament found once the conference
 *  season is over (from Nov 20), finished ones have a champion, and the NCAA bracket hangs together (each winner is in
 *  the slot its game feeds). */
async function postseasonChecks(db: Db, season: number): Promise<AuditRow[]> {
  const out: AuditRow[] = [];
  const rate = (agree: number, n: number) => (n ? Math.round((agree / n) * 1000) / 1000 : 0);
  const today = new Date().toISOString().slice(0, 10);
  const kv = await kvGet<{ tournaments: { conference: string; gender: string; complete: boolean; champion: string | null }[] }>(db, POSTSEASON_KEY(season));
  // Checked once the conference tournaments are over for the typical season (src/college/calendar.ts).
  if (today > typicalDates(season).selection || season < Number(today.slice(0, 4))) {
    const [ps, programs, confs] = await Promise.all([
      selectAll<any>(db, 'college_program_seasons', 'program_id,conference_id', (q) => q.eq('season', season).eq('division', 'd1').eq('ncaa_member', true).not('conference_id', 'is', null).order('program_id')),
      selectAll<any>(db, 'college_programs', 'id,gender', (q) => q.order('id')),
      selectAll<any>(db, 'college_conferences', 'id,name,short_name', (q) => q.order('id')),
    ]);
    const gender = new Map(programs.map((p) => [p.id, p.gender]));
    const name = new Map(confs.map((c) => [c.id, c.short_name ?? c.name]));
    const indep = new Set(confs.filter((c) => /independent/i.test(c.name)).map((c) => c.id));
    const size = new Map<string, number>();
    for (const r of ps) if (!indep.has(r.conference_id)) { const k = `${r.conference_id}|${gender.get(r.program_id)}`; size.set(k, (size.get(k) ?? 0) + 1); }
    const groups = [...size].filter(([, n]) => n >= 6).map(([k]) => k);
    const found = new Set((kv?.tournaments ?? []).map((t) => `${t.conference}|${t.gender}`));
    const missing = groups.filter((k) => !found.has(k));
    out.push({ area: 'college', check_key: 'post:conf-tourney', label: 'Postseason: D1 conferences (6+ teams) with their tournament found', target: 0.85, compared: groups.length, agree: groups.length - missing.length,
      rate: rate(groups.length - missing.length, groups.length), worst: missing.slice(0, 20).map((k) => { const [c, g] = k.split('|'); return { who: `${g === 'w' ? "Women's" : "Men's"} ${name.get(c!) ?? c}`, ours: 0, theirs: 1 }; }) });
    const done = (kv?.tournaments ?? []).filter((t) => t.complete);
    const noChamp = done.filter((t) => !t.champion);
    out.push({ area: 'college', check_key: 'post:conf-champion', label: 'Postseason: finished conference tournaments with a champion', target: 0.95, compared: done.length, agree: done.length - noChamp.length,
      rate: rate(done.length - noChamp.length, done.length), worst: noChamp.slice(0, 20).map((t) => ({ who: `${t.gender === 'w' ? "Women's" : "Men's"} ${name.get(t.conference) ?? t.conference}: final level, no shootout result`, ours: null, theirs: 1 })) });
  }
  for (const g of ['m', 'w'] as const) {
    const rows = await selectAll<any>(db, 'college_games', 'id,game_date,division,status,bracket_slot,home_program_id,away_program_id,home_score,away_score,shootout_winner',
      (q) => q.eq('season', season).eq('gender', g).eq('postseason_source', 'ncaa').not('bracket_slot', 'is', null).order('id'));
    if (!rows.length) continue;
    const { compared, bad } = bracketTree(rows, g === 'w' ? "Women's" : "Men's");
    out.push({ area: 'college', check_key: `post:ncaa-tree:${g}`, label: `Postseason: ${g === 'w' ? "women's" : "men's"} NCAA bracket, each winner in the next slot`, target: 1, compared, agree: compared - bad.length, rate: compared ? rate(compared - bad.length, compared) : 1, worst: bad.slice(0, 15) });
  }
  return out;
}

export async function statAudit(ctx: JobContext): Promise<void> {
  const season = Number(ctx.params.season ?? currentSeason());
  const rows = [...(await collegeChecks(ctx.db, season)), ...(await conferenceChecks(ctx.db, season)), ...(await postseasonChecks(ctx.db, season)), ...(await proChecks(ctx.db)), ...(await photoChecks(ctx.db, season).catch(() => []))];
  if (rows.length) { const { error } = await ctx.db.from('stat_audit_runs').insert(rows); if (error) throw new Error(`stat audit: ${error.message}`); }
  for (const r of rows) ctx.note(r.check_key, `${(r.rate * 100).toFixed(1)}% of ${r.compared}`);
  ctx.inc('checks', rows.length);
  ctx.inc('below_target', rows.filter((r) => r.target != null && r.rate < r.target).length);
}

registerJob('stat-audit', statAudit);
