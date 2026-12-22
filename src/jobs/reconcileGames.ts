// Choose source_of_truth per final game: 'site' when the school box score validated, else 'ncaa'.
import { registerJob, type JobContext } from './runner.js';
import { selectAll, kvSet } from '../db/client.js';
import { updateGame, listProgramSeasons, isOthersFixture, relinkGamePlayers } from '../db/repos.js';
import { nameKey } from '../normalize/names.js';
import { currentSeason, eastern } from './seasons.js';
import { isExhibitionName, isPlaceholderOpponent, setKnownConferences } from '../normalize/aliasIndex.js';
import { listConferences } from '../db/standingsRepo.js';
import { classifySeason } from './classifyPostseason.js';

interface G { id: string; status: string; home_program_id: string | null; away_program_id: string | null; home_score: number | null; away_score: number | null; ncaa_contest_id?: number | null; source_of_truth: string | null; site_fetched_at: string | null; ncaa_fetched_at: string | null; conference_game: boolean; postseason: boolean; tournament: string | null }
interface TS { game_id: string; program_id: string; source: string; is_home: boolean; goals: number | null; shots: number | null; yellow_cards: number | null }
interface PS { game_id: string; program_id: string; source: string; goals: number | null; participated: boolean }

/** params: { season?, all?, program? (seo) } — by default only games without a truth source or touched in the last 3 days. */
export async function reconcileGames(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const season = Number(ctx.params.season ?? currentSeason());
  let programIds: string[] | null = null;
  if (typeof ctx.params.program === 'string') { const { data } = await db.from('college_programs').select('id').eq('school_seo', ctx.params.program); programIds = (data ?? []).map((r: any) => r.id); }
  // Preseason exhibitions: NCAA.com's scoreboard lists every counted contest. A game not linked to one and dated before
  // the first linked contest of its gender and division is an exhibition, whatever the school schedule calls it.
  const openRows = await selectAll<{ id: string; gender: string; division: string | null; game_date: string; ncaa_contest_id: number | null }>(db, 'college_games', 'id,gender,division,game_date,ncaa_contest_id', (q) => q.eq('season', season));
  const opener = new Map<string, string>();
  for (const g of openRows) if (g.ncaa_contest_id && g.division) { const k = `${g.gender}_${g.division}`; if (!opener.has(k) || g.game_date < opener.get(k)!) opener.set(k, g.game_date); }
  for (const [k, d] of [...opener]) if (d > `${season}-09-01`) opener.delete(k); // a sweep that never covered August proves nothing
  // In season, NCAA.com's D1 scoreboard lists every counted game involving a D1 program (including games against NAIA
  // or junior-college teams). A D1 program's final that is not linked to a contest, on a date the scoreboard has
  // contests for that gender, is not in the official record (an exhibition, a scrimmage or a duplicate).
  const d1Seasons = await listProgramSeasons(db, season);
  const d1Member = new Set(d1Seasons.filter((x) => x.division === 'd1' && (x as { ncaa_member?: boolean }).ncaa_member !== false).map((x) => x.program_id));
  const covered = new Set(openRows.filter((g) => g.ncaa_contest_id && g.division === 'd1').map((g) => `${g.gender}|${g.game_date}`));
  const finalsUnlinked = await selectAll<{ id: string; gender: string; game_date: string; home_program_id: string | null; away_program_id: string | null }>(db, 'college_games', 'id,gender,game_date,home_program_id,away_program_id',
    (q) => q.eq('season', season).eq('status', 'final').is('ncaa_contest_id', null).eq('forfeit', false));
  // Games against a team outside NCAA membership (NAIA, junior colleges) are counted in official records even when
  // NCAA.com's scoreboard does not list them, so only D1-vs-D1 finals are removed this way.
  const bothD1 = (g: { home_program_id: string | null; away_program_id: string | null }) => !!g.home_program_id && !!g.away_program_id && d1Member.has(g.home_program_id) && d1Member.has(g.away_program_id);
  const uncounted = finalsUnlinked.filter((g) => covered.has(`${g.gender}|${g.game_date}`) && bothD1(g) && g.game_date < new Date(Date.now() - 86400_000).toISOString().slice(0, 10));
  for (let i = 0; i < uncounted.length; i += 100) await db.from('college_games').delete().in('id', uncounted.slice(i, i + 100).map((g) => g.id));
  ctx.inc('d1_unlinked_finals_deleted', uncounted.length);
  if (opener.size) {
    await kvSet(db, `season_open:${season}`, Object.fromEntries(opener));
    const pre = openRows.filter((g) => !g.ncaa_contest_id && g.division && opener.has(`${g.gender}_${g.division}`) && g.game_date < opener.get(`${g.gender}_${g.division}`)!);
    for (let i = 0; i < pre.length; i += 100) await db.from('college_games').delete().in('id', pre.slice(i, i + 100).map((g) => g.id));
    ctx.inc('preseason_exhibitions_deleted', pre.length);
  }
  await repairFixtures(ctx, season);
  await repairOrientation(ctx, season, ctx.params.all ? {} : { sinceDays: 3 });
  await repairLineSides(ctx, season, ctx.params.all ? {} : { sinceDays: 3 });
  await mergeDuplicateGames(ctx, season);
  let games = await selectAll<G>(db, 'college_games', 'id,status,home_program_id,away_program_id,home_score,away_score,source_of_truth,site_fetched_at,ncaa_fetched_at,conference_game,postseason,tournament,ncaa_contest_id',
    (q) => { q = q.eq('season', season).eq('status', 'final'); return ctx.params.all ? q : q.or(`source_of_truth.is.null,site_fetched_at.gte.${new Date(Date.now() - 3 * 86400000).toISOString()},ncaa_fetched_at.gte.${new Date(Date.now() - 3 * 86400000).toISOString()}`); });
  if (programIds) games = games.filter((g) => (g.home_program_id && programIds!.includes(g.home_program_id)) || (g.away_program_id && programIds!.includes(g.away_program_id)));
  const ids = games.map((g) => g.id);
  const team: TS[] = []; const players: PS[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    team.push(...await selectAll<TS>(db, 'college_game_team_stats', 'game_id,program_id,source,is_home,goals,shots,yellow_cards', (q) => q.in('game_id', chunk)));
    players.push(...await selectAll<PS>(db, 'college_game_player_stats', 'game_id,program_id,source,goals,participated', (q) => q.in('game_id', chunk)));
  }
  // Invariant: a team-stat row's is_home matches the game's home program (rows moved between fixtures of
  // opposite orientation would otherwise swap GF/GA in the aggregates).
  const homeOf = new Map(games.map((g) => [g.id, g.home_program_id]));
  for (const t of team) {
    const want = t.program_id === homeOf.get(t.game_id);
    if (homeOf.get(t.game_id) && t.is_home !== want) {
      await db.from('college_game_team_stats').update({ is_home: want }).eq('game_id', t.game_id).eq('program_id', t.program_id).eq('source', t.source);
      t.is_home = want; ctx.inc('is_home_repaired');
    }
  }
  const byGame = new Map<string, { site: TS[]; ncaa: TS[] }>();
  for (const t of team) { const e = byGame.get(t.game_id) ?? { site: [], ncaa: [] }; (t.source === 'site' ? e.site : e.ncaa).push(t); byGame.set(t.game_id, e); }
  // A school's box score paired positionally with an NCAA-linked fixture put each side's stats on the other program
  // (the school listed itself first). The game's score is NCAA.com's; when the site rows fit it only the other way
  // round, move the site rows (team, player lines, event sides) across.
  for (const g of games) {
    if (!g.ncaa_contest_id || g.home_score == null || g.away_score == null || g.home_score === g.away_score || !g.home_program_id || !g.away_program_id) continue;
    const e = byGame.get(g.id); if (!e || e.site.length !== 2) continue;
    const sh = e.site.find((t) => t.program_id === g.home_program_id), sa = e.site.find((t) => t.program_id === g.away_program_id);
    if (!sh || !sa || sh.goals == null || sa.goals == null) continue;
    if (sh.goals === g.home_score && sa.goals === g.away_score) continue;
    if (sh.goals !== g.away_score || sa.goals !== g.home_score) continue;
    await moveSourceRows(db, g.id, 'site', g.home_program_id, g.away_program_id);
    [sh.program_id, sa.program_id] = [sa.program_id, sh.program_id]; sh.is_home = false; sa.is_home = true;
    ctx.inc('site_box_sides_swapped');
  }
  const goalsBy = new Map<string, number>();
  for (const p of players) { const k = `${p.game_id}|${p.program_id}|${p.source}`; goalsBy.set(k, (goalsBy.get(k) ?? 0) + (p.goals ?? 0)); }

  // Non-member opponents (NAIA, junior colleges) rarely have their own box score line: only NCAA members must.
  const seasonRows = await listProgramSeasons(db, season);
  const memberOf = new Map(seasonRows.map((s) => [s.program_id, (s as { ncaa_member?: boolean }).ncaa_member !== false]));
  const valid = (g: G, rows: TS[], source: string) => {
    if (!g.home_program_id || !g.away_program_id || !rows.length) return false;
    const need = [g.home_program_id, g.away_program_id].filter((id) => memberOf.get(id) !== false);
    if (!need.every((id) => rows.some((r) => r.program_id === id))) return false;
    for (const r of rows) {
      const score = r.is_home ? g.home_score : g.away_score;
      if (score == null || r.goals !== score) return false;
      const pg = goalsBy.get(`${g.id}|${r.program_id}|${source}`);
      if (pg != null && pg !== score) return false;
    }
    return true;
  };

  // Tournament games first (conference tournaments found from the games, NCAA tournament games from NCAA.com), so the
  // conference flag below leaves them out of the conference tables.
  if (!programIds) await classifySeason(db, season, (k, n) => ctx.inc(k, n));
  // Conference flag: school schedules mark many non-conference games as "conference" (their descriptor cell also
  // carries TV/network text), so the flag is derived from membership instead: both sides in the same conference
  // for this season and not a postseason/tournament game. Applied to every game of the season (standings need
  // the scheduled ones too); the official conference tables verify the result.
  const conferenceOf = new Map((await listProgramSeasons(db, season)).map((s) => [s.program_id, s.conference_id as string | null]));
  const allGames = await selectAll<{ id: string; game_date: string; status: string; home_program_id: string | null; away_program_id: string | null; home_score: number | null; away_score: number | null; conference_game: boolean; postseason: boolean; tournament: string | null }>(db, 'college_games', 'id,game_date,status,home_program_id,away_program_id,home_score,away_score,conference_game,postseason,tournament', (q) => q.eq('season', season));
  const storedFlag = new Map(allGames.map((g) => [g.id, g.conference_game]));
  for (const g of allGames) {
    if (!g.home_program_id || !g.away_program_id) continue;
    if (programIds && !programIds.includes(g.home_program_id) && !programIds.includes(g.away_program_id)) continue;
    const hc = conferenceOf.get(g.home_program_id), ac = conferenceOf.get(g.away_program_id);
    const want = !!hc && hc === ac && !g.postseason && !g.tournament;
    // Decided in memory and written once at the end: writing here and then unflagging preseason meetings below
    // flipped those games every run (Cal Poly v San Diego St., 2026-08-30, flagged on one run and not the next).
    g.conference_game = want;
  }
  // Conference mates sometimes meet before conference play (a non-conference game). Where the conference publishes an
  // official table, a team with more flagged conference games than its official conference games played has its
  // earliest excess same-conference games unflagged, provided they precede its last non-conference game (a table that
  // merely lags behind the latest conference game never unflags a real one) and the opponent agrees. And only when the
  // record left is exactly the table's: counting games alone unflagged real conference games where the table was a
  // round behind (with the flags written once, 2026-11-29, that took 21 teams from matching their table to not).
  const official = await selectAll<{ program_id: string; conf_w: number | null; conf_l: number | null; conf_t: number | null }>(db, 'college_standings', 'program_id,conf_w,conf_l,conf_t', (q) => q.eq('season', season).eq('source', 'conference'));
  const offRec = new Map(official.filter((o) => o.conf_w != null).map((o) => [o.program_id, `${o.conf_w ?? 0}-${o.conf_l ?? 0}-${o.conf_t ?? 0}`]));
  const recordOf = (pid: string, list: { home_program_id: string | null; home_score: number | null; away_score: number | null }[]) => {
    let w = 0, l = 0, t = 0;
    for (const g of list) { if (g.home_score == null || g.away_score == null) continue; const me = g.home_program_id === pid ? g.home_score : g.away_score, them = g.home_program_id === pid ? g.away_score : g.home_score; if (me > them) w++; else if (me < them) l++; else t++; }
    return `${w}-${l}-${t}`;
  };
  if (official.length) {
    const offGp = new Map(official.filter((o) => o.conf_w != null).map((o) => [o.program_id, (o.conf_w ?? 0) + (o.conf_l ?? 0) + (o.conf_t ?? 0)]));
    const finalsBoth = allGames.filter((g) => g.status === 'final' && g.home_program_id && g.away_program_id);
    const lastNonConf = new Map<string, string>();
    const flagged = new Map<string, typeof finalsBoth>();
    for (const g of finalsBoth) for (const pid of [g.home_program_id!, g.away_program_id!]) {
      if (g.conference_game) flagged.set(pid, [...(flagged.get(pid) ?? []), g]);
      else if ((lastNonConf.get(pid) ?? '') < g.game_date) lastNonConf.set(pid, g.game_date);
    }
    const excess = new Map<string, Set<string>>();
    for (const [pid, list] of flagged) {
      const off = offGp.get(pid);
      if (off == null || list.length <= off) continue;
      list.sort((a, b) => a.game_date.localeCompare(b.game_date));
      const last = lastNonConf.get(pid) ?? '';
      const cut = list.slice(0, list.length - off).filter((g) => g.game_date < last);
      if (cut.length !== list.length - off || recordOf(pid, list.filter((g) => !cut.includes(g))) !== offRec.get(pid)) continue;
      excess.set(pid, new Set(cut.map((g) => g.id)));
    }
    for (const g of finalsBoth) {
      if (!g.conference_game) continue;
      const h = excess.get(g.home_program_id!), a = excess.get(g.away_program_id!);
      const hOk = h ? h.has(g.id) : !offGp.has(g.home_program_id!);
      const aOk = a ? a.has(g.id) : !offGp.has(g.away_program_id!);
      if ((h?.has(g.id) || a?.has(g.id)) && hOk && aOk) {
        g.conference_game = false; ctx.inc('conference_flag_preseason_meeting');
      }
    }
  }
  for (const g of allGames) {
    if (g.conference_game === storedFlag.get(g.id)) continue;
    await updateGame(db, g.id, { conference_game: g.conference_game });
    ctx.inc(g.conference_game ? 'conference_flag_set' : 'conference_flag_cleared');
  }
  for (const g of games) {
    const e = byGame.get(g.id) ?? { site: [], ncaa: [] };
    let truth: 'site' | 'ncaa' | null = null;
    if (valid(g, e.site, 'site')) truth = 'site';
    else if (valid(g, e.ncaa, 'ncaa')) truth = 'ncaa';
    else if (e.site.length === 2) truth = 'site';
    else if (e.ncaa.length === 2) truth = 'ncaa';
    if (e.site.length === 2 && e.ncaa.length === 2) {
      const differs = e.site.some((s) => { const n = e.ncaa.find((x) => x.program_id === s.program_id); return n && (n.goals !== s.goals || n.yellow_cards !== s.yellow_cards); });
      if (differs) ctx.inc('site_ncaa_disagreements');
    }
    if (truth !== g.source_of_truth) { await updateGame(db, g.id, { source_of_truth: truth }); ctx.inc(`truth_${truth ?? 'none'}`); }
    else ctx.inc('unchanged');
    if (!truth) ctx.inc('no_truth_source');
  }
  ctx.inc('games_checked', games.length);
}

registerJob('reconcile-games', reconcileGames);

/**
 * Fixture rows no source should have produced, and one that a later write undid:
 *  - a program playing itself, or a row whose "opponent" is two other teams ("A vs. B" from a tournament page),
 *    neither linked to NCAA.com nor carrying a box score: deleted;
 *  - a game whose day is over with both scores stored but still "scheduled" (a school that had not posted the
 *    result yet used to overwrite the opponent's final): marked final.
 */
/** Move one source's rows of a game (team stats, player lines, event sides) to the other program. program_id is a
 *  foreign key, so the rows are re-inserted with the sides exchanged (no placeholder id). */
async function moveSourceRows(db: JobContext['db'], gameId: string, source: string, homeId: string, awayId: string): Promise<void> {
  const flip = (pid: string | null) => (pid === homeId ? awayId : pid === awayId ? homeId : pid);
  for (const table of ['college_game_team_stats', 'college_game_player_stats', 'college_game_events'] as const) {
    const rows = await selectAll<Record<string, unknown>>(db, table, '*', (q) => q.eq('game_id', gameId).eq('source', source));
    if (!rows.length) continue;
    const del = await db.from(table).delete().eq('game_id', gameId).eq('source', source);
    if (del.error) throw new Error(`${table} delete: ${del.error.message}`);
    const next = rows.map((r) => {
      const x: Record<string, unknown> = { ...r, program_id: flip(r.program_id as string | null) };
      if (table === 'college_game_team_stats') x.is_home = x.program_id === homeId;
      if (table === 'college_game_events' && r.home_score != null) { x.home_score = r.away_score; x.away_score = r.home_score; }
      if (table === 'college_game_events') delete x.id;
      return x;
    });
    const ins = await db.from(table).insert(next);
    if (ins.error) throw new Error(`${table} insert: ${ins.error.message}`);
  }
}

/**
 * A fixture created from a school schedule with home and away the wrong way round (the "at" was missed): NCAA.com's
 * box score names each side's school, so when it lists our two programs the other way round and its score is ours in
 * its order, the fixture's sides are exchanged (the score already follows NCAA.com). Each source's team rows that then
 * fit only the other way round are moved across with their player lines and events. 2026: 24 games, 20 of them with
 * the winner reversed in our records (FDU's 8-0 win at Delaware State was a loss).
 */
export async function repairOrientation(ctx: JobContext, season: number, o: { sinceDays?: number; gameIds?: string[] } = {}): Promise<void> {
  const db = ctx.db;
  const games = await selectAll<{ id: string; game_date: string; home_program_id: string; away_program_id: string; home_name: string | null; away_name: string | null; home_seed: number | null; away_seed: number | null; home_score: number | null; away_score: number | null }>(db, 'college_games',
    'id,game_date,home_program_id,away_program_id,home_name,away_name,home_seed,away_seed,home_score,away_score',
    (q) => q.eq('season', season).eq('status', 'final').not('ncaa_contest_id', 'is', null).not('home_program_id', 'is', null).not('away_program_id', 'is', null));
  if (!games.length) return;
  const byId = new Map(games.map((g) => [g.id, g]));
  // Reading the side names out of every stored NCAA.com box score is slow (16,600 large rows a season): a normal run
  // looks at the ones fetched in the last few days, a full run (all) or a list of games at those only.
  type Raw = { game_id: string; rh: string | null; ra: string | null; rhs: string | null; ras: string | null };
  const RAW_COLS = 'game_id,rh:payload->home->>ncaaSeo,ra:payload->away->>ncaaSeo,rhs:payload->home->>score,ras:payload->away->>score';
  const raw: Raw[] = [];
  if (o.gameIds) {
    for (let i = 0; i < o.gameIds.length; i += 100) raw.push(...await selectAll<Raw>(db, 'college_game_raw', RAW_COLS, (q) => q.eq('source', 'ncaa').in('game_id', o.gameIds!.slice(i, i + 100))));
  } else {
    const since = o.sinceDays ? new Date(Date.now() - o.sinceDays * 86400_000).toISOString() : null;
    raw.push(...await selectAll<Raw>(db, 'college_game_raw', RAW_COLS, (q) => (since ? q.eq('source', 'ncaa').gte('fetched_at', since) : q.eq('source', 'ncaa'))));
  }
  const progs = await selectAll<{ id: string; school_seo: string; gender: string; name: string }>(db, 'college_programs', 'id,school_seo,gender,name', (q) => q.order('id'));
  const seoOf = new Map(progs.map((p) => [p.id, p.school_seo]));
  const progOf = new Map(progs.map((p) => [p.id, p]));
  const bySeo = new Map<string, string[]>();
  for (const p of progs) bySeo.set(`${p.school_seo}|${p.gender}`, [...(bySeo.get(`${p.school_seo}|${p.gender}`) ?? []), p.id]);
  for (const r of raw) {
    const g = byId.get(r.game_id); if (!g || !r.rh || !r.ra) continue;
    const hs = seoOf.get(g.home_program_id), as = seoOf.get(g.away_program_id);
    if (!hs || !as || hs === as) continue;
    if ((r.rh === hs) !== (r.ra === as)) { await repairWrongSide(ctx, season, g, r, progOf, bySeo); continue; }
    if (r.rh !== as || r.ra !== hs) continue;
    if (r.rhs == null || r.ras == null || Number(r.rhs) !== g.home_score || Number(r.ras) !== g.away_score) continue;
    const homeId = g.away_program_id, awayId = g.home_program_id;
    // The other school's schedule often made its own row for the game the right way round, which then never got a
    // result (FDU at Delaware State, 2026). An empty one (no score, no NCAA.com link, no stats) gives way; one with
    // data is left for a person to look at.
    const { data: twins } = await db.from('college_games').select('id,status,home_score,ncaa_contest_id').eq('game_date', g.game_date).eq('home_program_id', homeId).eq('away_program_id', awayId);
    let blocked = false;
    for (const t of (twins ?? []) as { id: string; status: string; home_score: number | null; ncaa_contest_id: number | null }[]) {
      const { count } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', t.id);
      const empty = t.status !== 'final' && t.home_score == null && t.ncaa_contest_id == null && !count;
      if (!empty) { blocked = true; break; }
      const del = await db.from('college_games').delete().eq('id', t.id);
      if (del.error) { blocked = true; break; }
      ctx.inc('orientation_empty_twin_deleted');
    }
    if (blocked) { ctx.inc('orientation_blocked'); continue; }
    await updateGame(db, g.id, { home_program_id: homeId, away_program_id: awayId, home_name: g.away_name, away_name: g.home_name, home_seed: g.away_seed, away_seed: g.home_seed });
    ctx.inc('orientation_fixed');
    if (g.home_score !== g.away_score) await moveFittingRows(db, ctx, g.id, homeId, awayId, g.home_score!, g.away_score!);
    // Player lines matched while the sides were swapped point at the other school's players.
    const rl = await relinkGamePlayers(db, g.id, season);
    ctx.inc('orientation_players_relinked', rl.relinked); ctx.inc('orientation_players_created', rl.created); ctx.inc('orientation_bogus_players_removed', rl.removed);
  }
}

/**
 * One side linked to the wrong school: NCAA.com's box score names our team on one side and a different school on the
 * other, with our score. Two ways it happened in 2026 (8 games): a conference-tournament pairing filled in crossed
 * (Johns Hopkins 2-1 Muhlenberg stored against Haverford, and Haverford's 5-0 at Dickinson against Muhlenberg), and a
 * small opponent matched by name to a bigger program (Penn St.-Mont Alto's 4-0 loss at Carlow on Penn State's record).
 * The side moves to the program NCAA.com names, with its rows; the player lines are matched again.
 */
async function repairWrongSide(ctx: JobContext, season: number,
  g: { id: string; game_date: string; home_program_id: string; away_program_id: string; home_score: number | null; away_score: number | null },
  r: { rh: string | null; ra: string | null; rhs: string | null; ras: string | null },
  progOf: Map<string, { id: string; school_seo: string; gender: string; name: string }>, bySeo: Map<string, string[]>): Promise<void> {
  const db = ctx.db;
  if (r.rhs == null || r.ras == null || Number(r.rhs) !== g.home_score || Number(r.ras) !== g.away_score) return;
  const homeWrong = r.ra === progOf.get(g.away_program_id)!.school_seo;
  const oldId = homeWrong ? g.home_program_id : g.away_program_id;
  const keepId = homeWrong ? g.away_program_id : g.home_program_id;
  const gender = progOf.get(keepId)!.gender;
  const cands = bySeo.get(`${homeWrong ? r.rh : r.ra}|${gender}`) ?? [];
  if (cands.length !== 1 || cands[0] === keepId) { ctx.inc('wrong_side_no_program'); return; }
  const newId = cands[0]!;
  const homeId = homeWrong ? newId : keepId, awayId = homeWrong ? keepId : newId;
  // The right pairing already stored on that day: an empty schedule row gives way, anything with data is left alone.
  const { data: twins } = await db.from('college_games').select('id,status,home_score,ncaa_contest_id').eq('game_date', g.game_date).neq('id', g.id)
    .or(`and(home_program_id.eq.${homeId},away_program_id.eq.${awayId}),and(home_program_id.eq.${awayId},away_program_id.eq.${homeId})`);
  for (const t of (twins ?? []) as { id: string; status: string; home_score: number | null; ncaa_contest_id: number | null }[]) {
    const { count } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', t.id);
    if (t.status === 'final' || t.home_score != null || t.ncaa_contest_id != null || count) { ctx.inc('wrong_side_blocked'); return; }
    const del = await db.from('college_games').delete().eq('id', t.id);
    if (del.error) { ctx.inc('wrong_side_blocked'); return; }
    ctx.inc('wrong_side_empty_twin_deleted');
  }
  const { count: clash } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', g.id).eq('program_id', newId);
  if (clash) { ctx.inc('wrong_side_blocked'); return; }
  const name = progOf.get(newId)!.name;
  await updateGame(db, g.id, homeWrong ? { home_program_id: newId, home_name: name } : { away_program_id: newId, away_name: name });
  for (const table of ['college_game_team_stats', 'college_game_player_stats', 'college_game_events'] as const) {
    const up = await db.from(table).update({ program_id: newId }).eq('game_id', g.id).eq('program_id', oldId);
    if (up.error) throw new Error(`${table} repoint: ${up.error.message}`);
  }
  ctx.inc('wrong_side_fixed');
  const rl = await relinkGamePlayers(db, g.id, season);
  ctx.inc('wrong_side_players_relinked', rl.relinked); ctx.inc('wrong_side_players_created', rl.created); ctx.inc('wrong_side_bogus_players_removed', rl.removed);
}

/**
 * Which of the game's programs each side of a stored box score is: 'straight' when the raw home side is our home
 * program, 'crossed' when it is our away one, by how many of each side's players are on each real roster. At least
 * 4 players must be explained and one way must lead by 3; a box score no roster explains (another game's) is
 * 'unexplained'.
 */
export function rawSidesWay(home: Set<string>, away: Set<string>, homeRoster: Set<string>, awayRoster: Set<string>): 'straight' | 'crossed' | 'unclear' | 'unexplained' {
  const hits = (side: Set<string>, roster: Set<string>) => [...side].filter((k) => roster.has(k)).length;
  const straight = hits(home, homeRoster) + hits(away, awayRoster), crossed = hits(home, awayRoster) + hits(away, homeRoster);
  if (Math.max(straight, crossed) < 4) return 'unexplained';
  if (Math.abs(straight - crossed) < 3) return 'unclear';
  return straight > crossed ? 'straight' : 'crossed';
}

/**
 * Player lines filed under the wrong team. The stored box score (college_game_raw) still lists each team's players
 * apart, so it settles which side a line belongs to: each raw side is tied to one of the game's programs by how many
 * of its players are on that program's roster, and a line on the other program moves across, then the lines are
 * matched to the rosters again. 2026: 183 game sides, about 3,250 lines, three shapes: NCAA.com lines stored the other
 * way round (Rockhurst 3-1 Fort Hays St., each team's NCAA lines on the other), and a school page's two teams all
 * stored under one (Caldwell at Saint Michael's: 45 lines on Saint Michael's). A raw side no roster explains (the wrong
 * game's box score) is left alone and counted.
 */
export async function repairLineSides(ctx: JobContext, season: number, o: { sinceDays?: number; gameIds?: string[] } = {}): Promise<void> {
  const db = ctx.db;
  type Raw = { game_id: string; source: string; hp: { firstName?: string; lastName?: string }[] | null; ap: { firstName?: string; lastName?: string }[] | null };
  const COLS = 'game_id,source,hp:payload->home->players,ap:payload->away->players';
  const raw: Raw[] = [];
  if (o.gameIds) {
    for (let i = 0; i < o.gameIds.length; i += 50) raw.push(...await selectAll<Raw>(db, 'college_game_raw', COLS, (q) => q.in('game_id', o.gameIds!.slice(i, i + 50))));
  } else {
    const since = new Date(Date.now() - (o.sinceDays ?? 3) * 86400_000).toISOString();
    raw.push(...await selectAll<Raw>(db, 'college_game_raw', COLS, (q) => q.gte('fetched_at', since)));
  }
  const byGame = new Map<string, Raw[]>();
  for (const r of raw) if (r.hp?.length && r.ap?.length) byGame.set(r.game_id, [...(byGame.get(r.game_id) ?? []), r]);
  // Box-score-only identities are made from lines, so they would vouch for the wrong side: count real roster rows only.
  const realRoster = async (pid: string) => {
    const rows = await selectAll<{ source: string; college_players: { name_key: string } }>(db, 'college_player_seasons', 'source,college_players!inner(name_key)', (q) => q.eq('program_id', pid).eq('season', season).neq('source', 'boxscore_only'));
    return new Set(rows.map((r) => r.college_players.name_key));
  };
  const real = new Map<string, Set<string>>();
  const realOf = async (pid: string) => { if (!real.has(pid)) real.set(pid, await realRoster(pid)); return real.get(pid)!; };
  const keyOf = (p: { firstName?: string; lastName?: string }) => nameKey(p.firstName ?? '', p.lastName ?? '');
  const scope = o.gameIds ? o.gameIds : [...byGame.keys()];
  for (const gameId of scope) {
    const sources = byGame.get(gameId) ?? [];
    const { data: g } = await db.from('college_games').select('id,home_program_id,away_program_id').eq('id', gameId).maybeSingle();
    if (!g?.home_program_id || !g?.away_program_id) continue;
    const P = [g.home_program_id as string, g.away_program_id as string];
    const [r0, r1] = [await realOf(P[0]!), await realOf(P[1]!)];
    let changed = false;
    for (const r of sources) {
      const home = new Set(r.hp!.map(keyOf)), away = new Set(r.ap!.map(keyOf));
      const way = rawSidesWay(home, away, r0, r1);
      if (way === 'unexplained') { ctx.inc('line_sides_unexplained'); continue; }
      if (way === 'unclear') continue;
      const homeProg = way === 'straight' ? P[0]! : P[1]!, awayProg = way === 'straight' ? P[1]! : P[0]!;
      const lines = await selectAll<Record<string, unknown>>(db, 'college_game_player_stats', '*', (q) => q.eq('game_id', gameId).eq('source', r.source));
      const target = (l: Record<string, unknown>) => {
        const k = nameKey(String(l.first_name ?? ''), String(l.last_name ?? ''));
        const inH = home.has(k), inA = away.has(k);
        return inH === inA ? (l.program_id as string) : inH ? homeProg : awayProg;
      };
      const moves = lines.filter((l) => target(l) !== l.program_id);
      if (!moves.length) continue;
      // Rewrite this source's lines for the game in one go (a swap would collide on the key mid-way); a line already
      // on the right side under the same key wins over a moved copy.
      const next = new Map<string, Record<string, unknown>>();
      for (const l of [...lines.filter((x) => !moves.includes(x)), ...moves]) {
        const t = target(l); const k = `${t}|${l.source_key}`;
        if (!next.has(k)) next.set(k, { ...l, program_id: t });
        else ctx.inc('line_sides_duplicates_dropped');
      }
      const del = await db.from('college_game_player_stats').delete().eq('game_id', gameId).eq('source', r.source);
      if (del.error) throw new Error(`line sides delete ${gameId}: ${del.error.message}`);
      const ins = await db.from('college_game_player_stats').insert([...next.values()]);
      if (ins.error) throw new Error(`line sides insert ${gameId}: ${ins.error.message}`);
      ctx.inc('line_sides_lines_moved', moves.length); ctx.inc(`line_sides_sources_fixed_${r.source}`);
      changed = true;
    }
    // A school page our parser read with both teams under one (Emerson at Connecticut College: the stored page itself
    // lists every player under the home side) can't settle it from the box score. Then the rosters do: a line whose
    // player is on the other team's roster and not on its own moves across, or goes when that side already has them.
    for (const source of ['site', 'ncaa']) {
      const lines = await selectAll<Record<string, unknown>>(db, 'college_game_player_stats', '*', (q) => q.eq('game_id', gameId).eq('source', source));
      if (!lines.length) continue;
      const keyOfLine = (l: Record<string, unknown>) => nameKey(String(l.first_name ?? ''), String(l.last_name ?? ''));
      const rosterOf = (pid: unknown) => (pid === P[0] ? r0 : pid === P[1] ? r1 : null);
      const other = (pid: unknown) => (pid === P[0] ? P[1]! : P[0]!);
      const moves = lines.filter((l) => { const own = rosterOf(l.program_id), opp = rosterOf(other(l.program_id)); const k = keyOfLine(l); return !!own && !!opp && !own.has(k) && opp.has(k); });
      if (!moves.length) continue;
      const target = (l: Record<string, unknown>) => (moves.includes(l) ? other(l.program_id) : (l.program_id as string));
      const onTarget = new Set(lines.filter((l) => !moves.includes(l)).map((l) => `${l.program_id}|${keyOfLine(l)}`));
      const next = new Map<string, Record<string, unknown>>();
      for (const l of [...lines.filter((x) => !moves.includes(x)), ...moves]) {
        const t = target(l);
        if (moves.includes(l) && onTarget.has(`${t}|${keyOfLine(l)}`)) { ctx.inc('line_sides_duplicates_dropped'); continue; }
        const k = `${t}|${l.source_key}`;
        if (!next.has(k)) next.set(k, { ...l, program_id: t }); else ctx.inc('line_sides_duplicates_dropped');
      }
      const del = await db.from('college_game_player_stats').delete().eq('game_id', gameId).eq('source', source);
      if (del.error) throw new Error(`line sides delete ${gameId}: ${del.error.message}`);
      const ins = await db.from('college_game_player_stats').insert([...next.values()]);
      if (ins.error) throw new Error(`line sides insert ${gameId}: ${ins.error.message}`);
      ctx.inc('line_sides_lines_moved_by_roster', moves.length);
      changed = true;
    }
    if (!changed) continue;
    ctx.inc('line_sides_games_fixed');
    const rl = await relinkGamePlayers(db, gameId, season);
    ctx.inc('line_sides_players_relinked', rl.relinked); ctx.inc('line_sides_players_created', rl.created); ctx.inc('line_sides_bogus_players_removed', rl.removed);
  }
}

/** Each source's team rows that fit the score only the other way round move across with their lines and events. */
async function moveFittingRows(db: JobContext['db'], ctx: JobContext, gameId: string, homeId: string, awayId: string, homeScore: number, awayScore: number): Promise<void> {
  const team = await selectAll<{ program_id: string; source: string; goals: number | null }>(db, 'college_game_team_stats', 'program_id,source,goals', (q) => q.eq('game_id', gameId));
  for (const source of [...new Set(team.map((t) => t.source))]) {
    const h = team.find((t) => t.source === source && t.program_id === homeId), a = team.find((t) => t.source === source && t.program_id === awayId);
    if (!h || !a || h.goals == null || a.goals == null) continue;
    if (h.goals === homeScore && a.goals === awayScore) continue;
    if (h.goals !== awayScore || a.goals !== homeScore) continue;
    await moveSourceRows(db, gameId, source, homeId, awayId);
    ctx.inc(`orientation_rows_moved_${source}`);
  }
}

/**
 * A rescheduled game kept twice: the row from the old schedule date with its result, beside the row NCAA.com linked
 * on the date it was played (same two programs, the same score from each side, one to three days apart, or up to seven
 * when one row is NCAA.com's alone and the other the school sites' alone, neither a tournament game). The unlinked row goes; box-score sources only it has move to the linked row first. 2026: 20
 * pairs, each counted twice in both teams' records (Chowan's 9-5-2 was 11-5-2).
 */
export async function mergeDuplicateGames(ctx: JobContext, season: number): Promise<void> {
  const db = ctx.db;
  const games = await selectAll<{ id: string; game_date: string; home_program_id: string; away_program_id: string; home_score: number; away_score: number; ncaa_contest_id: number | null; postseason: boolean; site_game_refs: Record<string, string> | null }>(db, 'college_games',
    'id,game_date,home_program_id,away_program_id,home_score,away_score,ncaa_contest_id,postseason,site_game_refs',
    (q) => q.eq('season', season).eq('status', 'final').not('home_program_id', 'is', null).not('away_program_id', 'is', null).not('home_score', 'is', null).not('away_score', 'is', null));
  const byPair = new Map<string, typeof games>();
  for (const g of games) { const k = [g.home_program_id, g.away_program_id].sort().join('|'); byPair.set(k, [...(byPair.get(k) ?? []), g]); }
  const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400_000;
  const scoreFor = (g: (typeof games)[number], pid: string) => (g.home_program_id === pid ? `${g.home_score}-${g.away_score}` : `${g.away_score}-${g.home_score}`);
  for (const list of byPair.values()) {
    if (list.length < 2) continue;
    for (const dup of list.filter((g) => !g.ncaa_contest_id && !g.postseason)) {
      const keepers = list.filter((k) => {
        if (k.id === dup.id || !k.ncaa_contest_id || k.postseason || scoreFor(k, dup.home_program_id) !== scoreFor(dup, dup.home_program_id)) return false;
        const d = days(k.game_date, dup.game_date);
        if (d >= 1 && d <= 3) return true;
        // Up to a week apart only when the two rows are one game seen from opposite sides: NCAA.com alone on one
        // (no school site links it), the school sites alone on the other (Chowan @ Ferrum, NCAA.com 10-20 and the
        // schools 10-24, 2-0 both). A real rematch is on both schools' schedules, so it carries site links.
        return d >= 1 && d <= 7 && !Object.keys(k.site_game_refs ?? {}).length && Object.keys(dup.site_game_refs ?? {}).length > 0;
      });
      if (keepers.length !== 1) continue;
      const keep = keepers[0]!;
      await mergeGameInto(db, keep, dup);
      list.splice(list.indexOf(dup), 1);
      ctx.inc('duplicate_games_merged');
    }
  }
}

/** Fold one stored copy of a game into the row kept for it: box-score sources only the copy has move across (sides
 *  re-read against the kept row's home team), school links are combined, and the copy is deleted (its child rows
 *  cascade). Used for rescheduled games stored twice, here and in sweep-scoreboard. */
export async function mergeGameInto(db: JobContext['db'], keep: { id: string; home_program_id: string | null; site_game_refs?: Record<string, string> | null },
  dup: { id: string; home_program_id: string | null; site_game_refs?: Record<string, string> | null }): Promise<void> {
  const swapped = keep.home_program_id !== dup.home_program_id;
  for (const table of ['college_game_team_stats', 'college_game_player_stats', 'college_game_events', 'college_game_raw'] as const) {
    const have = new Set((await selectAll<{ source: string }>(db, table, 'source', (q) => q.eq('game_id', keep.id))).map((r) => r.source));
    const rows = await selectAll<Record<string, unknown>>(db, table, '*', (q) => q.eq('game_id', dup.id));
    const move = rows.filter((r) => !have.has(r.source as string)).map((r) => {
      const x: Record<string, unknown> = { ...r, game_id: keep.id };
      if (table === 'college_game_team_stats') x.is_home = r.program_id === keep.home_program_id;
      if (table === 'college_game_events') { delete x.id; if (swapped && r.home_score != null) { x.home_score = r.away_score; x.away_score = r.home_score; } }
      return x;
    });
    if (!move.length) continue;
    const ins = await db.from(table).insert(move);
    if (ins.error) throw new Error(`${table} move: ${ins.error.message}`);
  }
  await updateGame(db, keep.id, { site_game_refs: { ...(dup.site_game_refs ?? {}), ...(keep.site_game_refs ?? {}) } });
  const del = await db.from('college_games').delete().eq('id', dup.id);
  if (del.error) throw new Error(`delete duplicate ${dup.id}: ${del.error.message}`);
}

export async function repairFixtures(ctx: JobContext, season: number): Promise<void> {
  const db = ctx.db;
  const today = eastern().date;
  const rows = await selectAll<any>(db, 'college_games', 'id,game_date,status,home_program_id,away_program_id,home_name,away_name,home_score,away_score,ncaa_contest_id,source_of_truth,created_at',
    (q) => q.eq('season', season).is('source_of_truth', null).neq('status', 'final'));
  const junk = rows.filter((g) => !g.ncaa_contest_id && ((g.home_program_id && g.home_program_id === g.away_program_id) || isOthersFixture(g.home_name ?? '') || isOthersFixture(g.away_name ?? '')));
  for (let i = 0; i < junk.length; i += 100) await db.from('college_games').delete().in('id', junk.slice(i, i + 100).map((g) => g.id));
  ctx.inc('junk_fixtures_deleted', junk.length);
  // A scrimmage or exhibition stored before the site sync learned to skip them, its name still saying so ("Schreiner
  // University (Scrimmage)" 0-1 Concordia (TX), 2026-08-30, a loss on Schreiner's record). Never one NCAA.com linked.
  const named = await selectAll<{ id: string; home_name: string | null; away_name: string | null }>(db, 'college_games', 'id,home_name,away_name',
    (q) => q.eq('season', season).is('ncaa_contest_id', null).or('home_name.ilike.*scrimmage*,away_name.ilike.*scrimmage*,home_name.ilike.*exh*,away_name.ilike.*exh*,home_name.ilike.*ex.*,away_name.ilike.*ex.*'));
  const exh = named.filter((g) => isExhibitionName(g.home_name ?? '') || isExhibitionName(g.away_name ?? ''));
  for (let i = 0; i < exh.length; i += 100) await db.from('college_games').delete().in('id', exh.slice(i, i + 100).map((g) => g.id));
  ctx.inc('named_exhibitions_deleted', exh.length);
  // Rescheduled games left behind (2026-12-21). A school's schedule matches a stored game a day either side
  // (findGame); a game moved further is stored again on its new day, and the row on the old day stayed "scheduled"
  // for ever: MIT v Wellesley on 2026-09-26, played 2026-09-30, still on MIT's schedule as an unplayed game.
  const finals = await selectAll<{ id: string; game_date: string; home_program_id: string; away_program_id: string; created_at: string }>(db, 'college_games', 'id,game_date,home_program_id,away_program_id,created_at',
    (q) => q.eq('season', season).eq('status', 'final').not('home_program_id', 'is', null).not('away_program_id', 'is', null));
  const moved = rescheduleLeftovers(rows, finals, today);
  const movedIds: string[] = [];
  for (const g of moved) {
    const { count } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', g.id);
    if (!count) movedIds.push(g.id);
  }
  for (let i = 0; i < movedIds.length; i += 100) await db.from('college_games').delete().in('id', movedIds.slice(i, i + 100));
  ctx.inc('reschedule_leftovers_deleted', movedIds.length);
  // Tournament slots a team never reached ("GNAC Semifinals", "NCAA Quarterfinals @ campus sites", "GNAC TBA1"),
  // stored as a final with no score and no opponent because the school's schedule marked the past slot complete.
  setKnownConferences((await listConferences(db)).map((c) => c.name));
  const slots = await selectAll<{ id: string; home_program_id: string | null; away_program_id: string | null; home_name: string | null; away_name: string | null }>(db, 'college_games', 'id,home_program_id,away_program_id,home_name,away_name',
    (q) => q.eq('season', season).eq('status', 'final').is('home_score', null).is('away_score', null).is('ncaa_contest_id', null).or('home_program_id.is.null,away_program_id.is.null'));
  const empty = slots.filter(isEmptySlot);
  const slotIds: string[] = [];
  for (const g of empty) {
    const { count } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', g.id);
    if (!count) slotIds.push(g.id);
  }
  for (let i = 0; i < slotIds.length; i += 100) await db.from('college_games').delete().in('id', slotIds.slice(i, i + 100));
  ctx.inc('empty_tournament_slots_deleted', slotIds.length);
  const scored = rows.filter((g) => g.status === 'scheduled' && g.game_date < today && g.home_score != null && g.away_score != null);
  for (const g of scored) await updateGame(db, g.id, { status: 'final' });
  ctx.inc('scored_fixtures_finalized', scored.length);
}

const pairOf = (g: { home_program_id: string | null; away_program_id: string | null }) => [g.home_program_id, g.away_program_id].sort().join('|');
const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86400_000;

/** Unplayed rows on a day already past that a game between the same two teams, stored after them and played within
 *  two weeks, replaced: the old date of a rescheduled game. Never a row NCAA.com links, one with a score, or one a
 *  box score made the truth; a rematch arranged after the first meeting (a conference tournament) is stored after
 *  that final, so the "stored after" test keeps it. */
export function rescheduleLeftovers<T extends { id: string; game_date: string; status: string; home_program_id: string | null; away_program_id: string | null; home_score: number | null; ncaa_contest_id: number | null; source_of_truth?: string | null; created_at: string }>(
  rows: T[], finals: { id: string; game_date: string; home_program_id: string | null; away_program_id: string | null; created_at: string }[], today: string): T[] {
  const byPair = new Map<string, typeof finals>();
  for (const f of finals) if (f.home_program_id && f.away_program_id) byPair.set(pairOf(f), [...(byPair.get(pairOf(f)) ?? []), f]);
  return rows.filter((g) => (g.status === 'scheduled' || g.status === 'postponed') && g.game_date < today && g.home_score == null && !g.ncaa_contest_id && !g.source_of_truth
    && !!g.home_program_id && !!g.away_program_id
    && (byPair.get(pairOf(g)) ?? []).some((f) => f.id !== g.id && dayGap(f.game_date, g.game_date) >= 1 && dayGap(f.game_date, g.game_date) <= 14 && f.created_at > g.created_at));
}

/** A final with no score, no NCAA.com contest and an empty side named as a tournament slot, not a team. */
export function isEmptySlot(g: { home_program_id: string | null; away_program_id: string | null; home_name: string | null; away_name: string | null }): boolean {
  const name = g.home_program_id == null ? g.home_name : g.away_program_id == null ? g.away_name : null;
  return name != null && isPlaceholderOpponent(name);
}
