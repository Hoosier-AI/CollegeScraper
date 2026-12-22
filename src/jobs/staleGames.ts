// Past games still "scheduled" or "postponed" with no result (2026-12-21: 542 in 2026). Each is settled from evidence,
// in this order, and only through the normal writes:
//   1. NCAA.com's scoreboard, for games linked to a contest: a result is read in through fetch-games-ncaa; a contest
//      NCAA.com shows as postponed ("O") or cancelled with no make-up is cancelled here, one made up on another day
//      is the old date of a moved game.
//   2. The schools' own schedules (the pages sync-site reads; PrestoSports sites are never read): a result is written
//      through writeSchedule; cancelled or postponed with no make-up is cancelled; the same opponent on another day
//      is a moved game; another opponent on that day means the stored opponent was wrong (a name resolved to the wrong
//      school: "University of Northwestern (MN)" stored as Northwestern) and the real game is its own row.
//   3. Our own finals: the same pair played within 30 days (moved), or the team's NCAA.com-listed game that day was
//      against someone else (replaced).
// Moved and replaced rows are deleted, as reconcile-games does with a rescheduled game's old date (never one with a
// box score). A game nothing settles is auto-closed: status 'cancelled' with closed_reason "no result found, auto-closed
// <date>" (migration 220). That keeps it off schedules (college_v_schedule leaves closed rows out), out of records
// (finals only) and out of the sitemaps (finals only) without deleting it, and a result that turns up later re-opens it
// (the migration's trigger clears the reason when a score or a final arrives).
// params: { season?, apply?: boolean (default false: count only), min_days?: number (default 10), program?: seo, sites?: boolean (default true) }
import { registerJob, getJob, type JobContext } from './runner.js';
import { makeFetcher } from './fetcher.js';
import { makeTransport } from './fetchGamesNcaa.js';
import { kvGet, kvSet } from '../db/client.js';
import { listGames, listPrograms, listSchools, listProgramSeasons, updateGame, writeSchedule, type GameRow } from '../db/repos.js';
import { listConferences } from '../db/standingsRepo.js';
import { buildAliasIndex, makeResolver, resolveNameExact, setKnownConferences, setMembership, cleanOpponentName } from '../normalize/aliasIndex.js';
import { scoreboardDay } from '../sources/ncaa/scoreboardGql.js';
import { adapterFor } from '../sources/sites/detect.js';
import { inSeason } from '../sources/sites/sidearm/common.js';
import { currentSeason, eastern } from './seasons.js';
import type { Division, Gender, ScheduleEntry, SiteContext } from '../model.js';
import { log } from '../log.js';

export type StaleOutcome = 'duplicate' | 'exhibition' | 'played_ncaa' | 'played_site' | 'cancelled_source' | 'moved' | 'replaced' | 'no_evidence';
type Row = GameRow & { closed_reason?: string | null };
type Final = { id: string; game_date: string; home_program_id: string | null; away_program_id: string | null; ncaa_contest_id: number | null };

const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86400_000;
const samePair = (a: { home_program_id: string | null; away_program_id: string | null }, b: { home_program_id: string | null; away_program_id: string | null }) =>
  !!a.home_program_id && !!a.away_program_id && [a.home_program_id, a.away_program_id].sort().join('|') === [b.home_program_id, b.away_program_id].sort().join('|');
export const autoCloseReason = (date: string) => `no result found, auto-closed ${date}`;

/** What the NCAA.com scoreboard says about a linked game: a result, postponed or cancelled, or nothing yet. */
export function ncaaVerdict(x: { state: string; gameStateRaw?: string | null; home: { score: number | null }; away: { score: number | null } } | undefined): 'played' | 'off' | null {
  if (!x) return null;
  if (x.state === 'final' || (x.home.score != null && x.away.score != null)) return 'played';
  if (x.state === 'postponed' || x.state === 'cancelled' || x.gameStateRaw === 'O') return 'off';
  return null;
}

/** What one school's schedule says about a stored game it should list (the other team is `opp`). */
export function siteVerdict(g: { game_date: string }, entries: (ScheduleEntry & { oppId: string | null })[], opp: string, oppName: string | null): { outcome: StaleOutcome | 'off'; entry?: ScheduleEntry } | null {
  const name = oppName ? cleanOpponentName(oppName).toLowerCase() : null;
  const isOpp = (e: ScheduleEntry & { oppId: string | null }) => e.oppId === opp || (!!name && cleanOpponentName(e.opponentName).toLowerCase() === name);
  const near = entries.filter((e) => isOpp(e) && dayGap(e.date, g.game_date) <= 1);
  // The school lists it as an exhibition: not a game for the records (writeSchedule skips them).
  if (near.length && near.every((e) => e.isExhibition)) return { outcome: 'exhibition' };
  const played = near.find((e) => e.result);
  if (played) return { outcome: 'played_site', entry: played };
  const elsewhere = entries.some((e) => isOpp(e) && dayGap(e.date, g.game_date) > 1);
  if (near.some((e) => e.state === 'cancelled' || e.state === 'postponed')) return { outcome: elsewhere ? 'moved' : 'off' };
  if (near.length) return null; // still listed, no result: says nothing
  if (elsewhere) return { outcome: 'moved' };
  // Someone else on that very day: the stored opponent was not this school's opponent.
  if (entries.some((e) => e.date === g.game_date && !e.isExhibition && !isOpp(e) && (e.result || e.state === 'final'))) return { outcome: 'replaced' };
  return null; // dropped from the schedule without a word: no evidence either way
}

/** The program already has this entry's result on that day against someone other than the stored row's opponent. */
export function sameResultElsewhere(g: { id: string; home_program_id: string | null; away_program_id: string | null }, pid: string, e: ScheduleEntry, games: GameRow[]): boolean {
  const opp = pid === g.home_program_id ? g.away_program_id : g.home_program_id;
  return games.some((x) => x.id !== g.id && x.game_date === e.date && x.status === 'final' && (x.home_program_id === pid || x.away_program_id === pid)
    && (x.home_program_id === pid ? x.away_program_id : x.home_program_id) !== opp
    && (x.home_program_id === pid ? [x.home_score, x.away_score] : [x.away_score, x.home_score]).join('-') === `${e.result!.teamScore}-${e.result!.opponentScore}`);
}

/** The game is already in, on another row: the same pair has a final within a day (sides often swapped). */
export function isTwinOfFinal(g: Row | { id: string; game_date: string; home_program_id: string | null; away_program_id: string | null }, finals: Final[]): boolean {
  return finals.some((f) => f.id !== g.id && samePair(f, g) && dayGap(f.game_date, g.game_date) <= 1);
}

/** Our own finals: the pair played within 30 days (moved), or a team's NCAA.com-listed game that day was against another side. */
export function dbVerdict(g: Row, finals: Final[]): StaleOutcome | null {
  if (finals.some((f) => f.id !== g.id && samePair(f, g) && dayGap(f.game_date, g.game_date) <= 30)) return 'moved';
  const other = (pid: string | null) => !!pid && finals.some((f) => f.id !== g.id && f.game_date === g.game_date && f.ncaa_contest_id && (f.home_program_id === pid || f.away_program_id === pid) && !samePair(f, g));
  if (other(g.home_program_id) && other(g.away_program_id)) return 'replaced';
  return null;
}

export async function closeStaleGames(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const season = Number(ctx.params.season ?? currentSeason());
  const apply = ctx.params.apply === true;
  const minDays = Math.max(3, Number(ctx.params.min_days ?? 10));
  const today = eastern().date;
  const cutoff = eastern(new Date(Date.now() - minDays * 86400_000)).date;
  const all = await listGames(db, season) as Row[];
  let stale = all.filter((g) => ['scheduled', 'postponed', 'live'].includes(g.status) && g.home_score == null && g.away_score == null && g.game_date <= cutoff && !g.closed_reason);
  const programs = await listPrograms(db);
  if (typeof ctx.params.program === 'string') { const ids = new Set(programs.filter((p) => p.school_seo === ctx.params.program).map((p) => p.id)); stale = stale.filter((g) => ids.has(g.home_program_id ?? '') || ids.has(g.away_program_id ?? '')); }
  ctx.inc('stale', stale.length);
  if (!stale.length) return;
  const finals: Final[] = all.filter((g) => g.status === 'final' && g.home_score != null).map((g) => ({ id: g.id, game_date: g.game_date, home_program_id: g.home_program_id, away_program_id: g.away_program_id, ncaa_contest_id: g.ncaa_contest_id }));
  const verdict = new Map<string, { outcome: StaleOutcome; why: string; program?: string; entry?: ScheduleEntry }>();
  const settle = (g: Row, outcome: StaleOutcome, why: string, extra: { program?: string; entry?: ScheduleEntry } = {}) => { if (!verdict.has(g.id)) verdict.set(g.id, { outcome, why, ...extra }); };
  const fetcher = makeFetcher(db);

  // 0. Already played and in, on another row: a schedule's copy of the game left beside the final (2026: 21, most with
  // home and away swapped, from schedule rows whose opponent was matched only after the other school's row existed).
  for (const g of stale) if (isTwinOfFinal(g, finals)) settle(g, 'duplicate', 'the same teams have a final within a day');

  // 1. NCAA.com's scoreboard for linked games (one read per day, gender and division).
  const linked = stale.filter((g) => g.ncaa_contest_id && g.division && !verdict.has(g.id));
  if (linked.length) {
    const { store } = makeTransport(db, fetcher); await store.init();
    const days = new Map<string, Row[]>();
    for (const g of linked) { const k = `${g.gender}|${g.division}|${g.game_date}`; days.set(k, [...(days.get(k) ?? []), g]); }
    for (const [k, gs] of days) {
      const [gender, division, date] = k.split('|') as [Gender, Division, string];
      let day: Awaited<ReturnType<typeof scoreboardDay>> = [];
      try { day = await scoreboardDay(fetcher, store, gender, division, date); } catch (err) { ctx.inc('scoreboard_errors'); log.warn({ k, err: String(err) }, 'stale games: scoreboard'); continue; }
      const byId = new Map(day.map((x) => [x.contestId, x]));
      for (const g of gs) {
        const v = ncaaVerdict(byId.get(String(g.ncaa_contest_id)));
        if (v === 'played') settle(g, 'played_ncaa', 'NCAA.com has a result');
        else if (v === 'off') settle(g, dbVerdict(g, finals) === 'moved' ? 'moved' : 'cancelled_source', 'NCAA.com: postponed or cancelled' + (dbVerdict(g, finals) === 'moved' ? ', played on another day' : ', no make-up'));
      }
    }
  }

  // 2. The schools' schedules (each school read once; PrestoSports has no adapter and is never read).
  if (ctx.params.sites !== false) {
    const schools = new Map((await listSchools(db)).map((s) => [s.seo, s]));
    const seasons = await listProgramSeasons(db, season);
    const divisionOf = new Map(seasons.map((s) => [s.program_id, s.division as string]));
    const conferenceOf = new Map(seasons.map((s) => [s.program_id, (s.conference_id as string | null) ?? null]));
    setKnownConferences((await listConferences(db)).map((c) => c.name));
    setMembership(new Map(seasons.map((x) => [x.program_id, (x as { ncaa_member?: boolean }).ncaa_member !== false])));
    const index = buildAliasIndex(programs, schools);
    const byId = new Map(programs.map((p) => [p.id, p]));
    const read = new Map<string, Promise<(ScheduleEntry & { oppId: string | null; exactId: string | null })[] | null>>();
    const scheduleOf = (pid: string) => {
      if (!read.has(pid)) read.set(pid, (async () => {
        const p = byId.get(pid); const school = p ? schools.get(p.school_seo) : null;
        const adapter = school ? adapterFor(school.site_platform) : null;
        if (!p || !school?.athletics_host || !adapter || p.site_status !== 'ok') return null;
        const site: SiteContext = { host: school.athletics_host, baseUrl: `https://${school.athletics_host}`, gender: p.gender, season, sportSlug: p.site_sport_slug, sportId: p.site_sport_id, teamSlug: p.site_team_slug };
        try {
          const resolve = makeResolver(index, { gender: p.gender, ownDivision: divisionOf.get(pid) ?? null, ownConference: conferenceOf.get(pid) ?? null, divisionOf, conferenceOf });
          const entries = (await adapter.schedule(fetcher, site)).filter((e) => inSeason(e.date, season));
          ctx.inc('schedules_read');
          const scope = { gender: p.gender, ownDivision: divisionOf.get(pid) ?? null, ownConference: conferenceOf.get(pid) ?? null, divisionOf, conferenceOf };
          return Promise.all(entries.map(async (e) => ({ ...e, oppId: await resolve(e.opponentName), exactId: resolveNameExact(index, scope, e.opponentName) })));
        } catch (err) { ctx.inc('schedule_read_errors'); log.debug({ seo: p.school_seo, err: String(err) }, 'stale games: schedule'); return null; }
      })());
      return read.get(pid)!;
    };
    const open = stale.filter((g) => !verdict.has(g.id) && g.home_program_id && g.away_program_id);
    // The school whose schedule stored the row (its own side has no name) is asked first.
    const order = (g: Row) => (g.home_name == null ? [g.home_program_id!, g.away_program_id!] : [g.away_program_id!, g.home_program_id!]);
    let i = 0;
    const worker = async () => {
      while (i < open.length) {
        const g = open[i++]!;
        if (await ctx.cancelled()) return;
        let off = false, readAny = false;
        for (const pid of order(g)) {
          const entries = await scheduleOf(pid);
          if (!entries) continue;
          readAny = true;
          const opp = pid === g.home_program_id ? g.away_program_id! : g.home_program_id!;
          const v = siteVerdict(g, entries, opp, pid === g.home_program_id ? g.away_name : g.home_name);
          if (!v) continue;
          if (v.outcome === 'off') { off = true; continue; }
          // A result whose opponent name still resolves to the wrong school: the program already has that very result
          // that day against another team (the real game), so this row is the mis-resolved twin, not a game to score.
          if (v.outcome === 'played_site' && v.entry?.result && sameResultElsewhere(g, pid, v.entry, all)) { settle(g, 'replaced', `school schedule (${byId.get(pid)?.school_seo}): result already on another game`); break; }
          // A result is written only through an exact name match: a loose one can be another school ("Florida College").
          if (v.outcome === 'played_site' && (v.entry as { exactId?: string | null }).exactId !== opp) { ctx.inc('played_loose_match_skipped'); continue; }
          settle(g, v.outcome, `school schedule (${byId.get(pid)?.school_seo})`, { program: pid, entry: v.entry });
          break;
        }
        if (!verdict.has(g.id) && off) settle(g, 'cancelled_source', 'school schedule: cancelled or postponed, no make-up');
        if (readAny) ctx.inc('games_checked_on_sites');
      }
    };
    await Promise.all([...Array(6)].map(worker));
  }

  // 3. Our own finals; 4. nothing: auto-close.
  for (const g of stale) {
    const v = dbVerdict(g, finals);
    if (v) settle(g, v, v === 'moved' ? 'same teams played within 30 days' : 'both teams played someone else that day (NCAA.com)');
    settle(g, 'no_evidence', 'no source has a result or a cancellation');
  }

  const counts: Record<string, number> = {};
  for (const v of verdict.values()) counts[v.outcome] = (counts[v.outcome] ?? 0) + 1;
  for (const [k, n] of Object.entries(counts)) ctx.inc(`outcome_${k}`, n);
  ctx.note('outcomes', JSON.stringify(counts));
  // Every verdict, for review (the dry run's list of what would happen to which game).
  await kvSet(db, `stale_games:${season}`, { at: new Date().toISOString(), apply, min_days: minDays, counts,
    games: [...verdict].map(([id, v]) => { const g = stale.find((x) => x.id === id)!; return { id, date: g.game_date, gender: g.gender, division: g.division, status: g.status, home: g.home_program_id, away: g.away_program_id, contest: g.ncaa_contest_id, outcome: v.outcome, why: v.why }; }) });
  if (!apply) { ctx.note('mode', 'dry run: nothing written'); return; }

  // Apply, each through the normal write.
  const byGame = new Map(stale.map((g) => [g.id, g]));
  const contests = [...verdict].filter(([, v]) => v.outcome === 'played_ncaa').map(([id]) => String(byGame.get(id)!.ncaa_contest_id));
  if (contests.length) { const fn = getJob('fetch-games-ncaa'); if (fn) await fn({ ...ctx, params: { season, contest_ids: contests, refetch: true }, inc: (k, by = 1) => ctx.inc(`fetch-games-ncaa.${k}`, by), note: (k, v) => ctx.note(`fetch-games-ncaa.${k}`, v) }); }
  const sitePlayed = [...verdict].filter(([, v]) => v.outcome === 'played_site');
  if (sitePlayed.length) {
    const seasons = await listProgramSeasons(db, season);
    const division = new Map(seasons.map((s) => [s.program_id, s.division as Division]));
    for (const [id, v] of sitePlayed) {
      const g = byGame.get(id)!; const p = programs.find((x) => x.id === v.program)!; const school = (await listSchools(db)).find((s) => s.seo === p.school_seo)!;
      const opp = v.program === g.home_program_id ? g.away_program_id! : g.home_program_id!;
      await writeSchedule(db, { programId: p.id, season, gender: p.gender, division: division.get(p.id) ?? null, host: school.athletics_host ?? '', entries: [v.entry!], resolveOpponent: async () => opp, existing: all });
      ctx.inc('results_written');
    }
  }
  for (const [id, v] of verdict) {
    if (v.outcome === 'cancelled_source') { await updateGame(db, id, { status: 'cancelled' }); ctx.inc('cancelled_per_source'); }
    else if (v.outcome === 'no_evidence') { await updateGame(db, id, { status: 'cancelled', closed_reason: autoCloseReason(today), closed_at: new Date().toISOString() }); ctx.inc('auto_closed'); }
    else if (v.outcome === 'moved' || v.outcome === 'replaced' || v.outcome === 'duplicate' || v.outcome === 'exhibition') {
      // Deleted only when the school's own schedule shows the game elsewhere and NCAA.com never listed it: nothing
      // will write it back. Otherwise (NCAA.com still lists the contest, or only our finals say so) a deleted row would
      // come back with the next sweep or schedule read, so it is closed instead, which those writes leave alone.
      const g = byGame.get(id)!;
      // A duplicate goes either way: any schedule read finds the final within a day and writes there.
      if (g.ncaa_contest_id || (!v.program && v.outcome !== 'duplicate')) {
        const why = v.outcome === 'moved' ? 'played on another date' : v.outcome === 'duplicate' ? 'duplicate of a played game' : v.outcome === 'exhibition' ? 'exhibition' : 'not this pairing (opponent matched wrongly)';
        await updateGame(db, id, { status: 'cancelled', closed_reason: `${why}, auto-closed ${today}`, closed_at: new Date().toISOString() });
        ctx.inc(`${v.outcome}_closed`); continue;
      }
      const { count } = await db.from('college_game_team_stats').select('game_id', { count: 'exact', head: true }).eq('game_id', id);
      if (count) { ctx.inc('kept_has_box_score'); continue; }
      const del = await db.from('college_games').delete().eq('id', id);
      if (del.error) { ctx.inc('delete_errors'); continue; }
      ctx.inc(`${v.outcome}_deleted`);
    }
  }
}

/** The per-game verdicts of the last run for a season. */
export async function lastStaleReport(db: JobContext['db'], season: number) { return kvGet(db, `stale_games:${season}`); }

registerJob('close-stale-games', closeStaleGames);
