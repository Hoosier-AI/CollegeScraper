// pro-scoreboard: every match worldwide on a day is one request (fixtures?date=, UTC days). Fixtures of enabled
// competitions are stored with their clubs; a final that still lacks detail queues pro-final-detail.
// pro-live: one request for every match in play (fixtures?live=all) while any is live, for minute-by-minute scores;
// a match that drops off the live list is asked for by id, which brings its final score and its detail at once.
import { registerJob, enqueue, type JobContext } from '../runner.js';
import { kvGet, kvSet, selectAll } from '../../db/client.js';
import { parseFixture, teamsOf, type AfFixtureItem } from '../../sources/apiFootball/parse.js';
import { leagueIndex, upsertFixtures, upsertTeamStubs, type LeagueInfo } from '../../db/proRepo.js';
import { addDays, utcDate, withApi } from './shared.js';
import { fetchDetails, refreshTouched } from './detail.js';
import type { Db } from '../../db/client.js';
import { coverageOf } from './coverage.js';
import { noticesFor, notifyPlaibookPro, type ProNotice } from './notify.js';
import { observeProFixtures } from '../../push/snapshots.js';
import { PLAYOFF_FORMATS } from '../../pro/playoffFormats.js';
import { roundRank } from '../../pro/bracket.js';
import { isUsScene } from '../../sources/apiFootball/leagues.js';
import type { ApiFootball } from '../../sources/apiFootball/client.js';

/** Store the fixtures of enabled competitions; returns how many finals still need detail. */
export async function storeFixtures(db: Db, items: AfFixtureItem[], leagues: Map<number, LeagueInfo>): Promise<{ stored: number; finals: number; skipped: number }> {
  const kept = items.filter((it) => leagues.get(it.league.id)?.enabled);
  await upsertTeamStubs(db, teamsOf(kept, (id) => leagues.get(id)?.gender ?? null));
  const rows = kept.map(parseFixture);
  await upsertFixtures(db, rows);
  return { stored: rows.length, finals: rows.filter((r) => r.status === 'final').length, skipped: items.length - kept.length };
}

/**
 * Which UTC days to read. 'today' every run; 'recent' adds yesterday (late finals, overnight results) and tomorrow
 * (kickoff times). 'auto' (the scheduled default) is 'recent' in the first ten minutes of each hour, else 'today'.
 */
export function scoreboardDays(mode: string, now = Date.now()): string[] {
  const today = utcDate(now);
  const recent = mode === 'recent' || (mode === 'auto' && new Date(now).getUTCMinutes() < 10);
  return recent ? [addDays(today, -1), today, addDays(today, 1)] : [today];
}

/** params: { dates?: string[] (YYYY-MM-DD, UTC), days?: 'auto' | 'today' | 'recent' } */
export async function proScoreboard(ctx: JobContext): Promise<void> {
  await withApi(ctx, async (api) => {
    const leagues = await leagueIndex(ctx.db);
    if (!leagues.size) { ctx.note('skipped', 'no catalog yet: run pro-catalog'); return; }
    const given = Array.isArray(ctx.params.dates) ? (ctx.params.dates as unknown[]).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [];
    const days = given.length ? given : scoreboardDays(String(ctx.params.days ?? 'auto'));
    let finals = 0;
    const pushFinals: number[] = [];
    for (const date of days) {
      const res = await api.get<AfFixtureItem>('fixtures', { date });
      const r = await storeFixtures(ctx.db, res.response, leagues);
      // App alerts: the finals just stored that kicked off in the last 12 hours (older ones cannot alert).
      try { for (const it of res.response) if (leagues.get(it.league.id)?.enabled) { const f = parseFixture(it); if (f.status === 'final' && Date.now() - Date.parse(f.kickoff) < 12 * 3600_000) pushFinals.push(f.id); } } catch { /* alerts never stop the scores */ }
      ctx.inc('fixtures', r.stored); ctx.inc('skipped_disabled', r.skipped); finals += r.finals;
      await ctx.heartbeat();
    }
    // Once an hour: the US playoffs' own fixtures (a Game 3 or the next round appears in no day's list until it is
    // played or scheduled) and the games stuck on 'scheduled' after kickoff.
    if (!given.length && days.length > 1) {
      try { finals += await playoffSeasons(ctx, api, leagues); } catch (e) { ctx.note('playoffs_error', String((e as Error).message ?? e).slice(0, 200)); }
      try { await stuckGames(ctx, api, leagues); } catch (e) { ctx.note('stuck_error', String((e as Error).message ?? e).slice(0, 200)); }
    }
    ctx.inc('finals', finals);
    if (finals) await enqueue(ctx.db, 'pro-final-detail', {});
    // App alerts: a final pro-live did not see end still gets its full-time alert (one already sent is not repeated).
    try { const n = await observeProFixtures(ctx.db, pushFinals); if (n) ctx.inc('push_events', n); } catch { /* alerts never stop the scores */ }
  });
}

const DAY = 86400_000;

/** While a US playoff is on (a playoff game in the last 12 or next 20 days, or the regular season just over): its
 *  season's fixtures, one request, keeping only the playoff rounds (the season's other 500 games are left alone). */
async function playoffSeasons(ctx: JobContext, api: ApiFootball, leagues: Map<number, LeagueInfo>): Promise<number> {
  let finals = 0;
  const now = Date.now();
  for (const f of Object.values(PLAYOFF_FORMATS)) {
    const l = leagues.get(f.league);
    if (!l?.enabled || l.current_season == null) continue;
    const { data } = await ctx.db.from('pro_fixtures').select('kickoff,round,status').eq('league_id', f.league).eq('season', l.current_season)
      .gte('kickoff', new Date(now - 14 * DAY).toISOString()).lte('kickoff', new Date(now + 20 * DAY).toISOString()).limit(400);
    const rows = (data ?? []) as { kickoff: string; round: string | null; status: string }[];
    const playoff = rows.some((r) => roundRank(r.round).stage === 'knockout');
    // The regular season just ended and the bracket is not out yet: its last games within 10 days, none still to play.
    const regular = rows.filter((r) => roundRank(r.round).stage === 'league');
    const justOver = regular.length > 0 && regular.every((r) => r.status === 'final') && regular.some((r) => Date.parse(r.kickoff) > now - 10 * DAY);
    if (!playoff && !justOver) continue;
    const res = await api.get<AfFixtureItem>('fixtures', { league: f.league, season: l.current_season });
    const items = res.response.filter((it) => roundRank(it.league.round).stage !== 'league');
    const r = await storeFixtures(ctx.db, items, leagues);
    ctx.inc(`playoff_fixtures_${f.key}`, r.stored); finals += r.finals;
    await ctx.heartbeat();
  }
  return finals;
}

/** US-scene games still 'scheduled' or 'live' 3 hours after kickoff (up to 14 days back): read again by id. A result
 *  the day lists missed (a late final, a kickoff moved past midnight) would otherwise drop out of every list. */
async function stuckGames(ctx: JobContext, api: ApiFootball, leagues: Map<number, LeagueInfo>): Promise<void> {
  const now = Date.now();
  const us = [...leagues.values()].filter((l) => l.enabled && isUsScene(l.id, l.country)).map((l) => l.id);
  if (!us.length) return;
  const { data } = await ctx.db.from('pro_fixtures').select('id').in('status', ['scheduled', 'live']).in('league_id', us)
    .lt('kickoff', new Date(now - 3 * 3600_000).toISOString()).gt('kickoff', new Date(now - 14 * DAY).toISOString()).order('kickoff', { ascending: false }).limit(40);
  const ids = ((data ?? []) as { id: number }[]).map((r) => Number(r.id));
  if (!ids.length) return;
  await fetchDetails(ctx, api, ids, leagues);
  ctx.inc('stuck_reread', ids.length);
}

/** True when the scheduler should run pro-live: something is in play, or kicks off within the next few minutes. */
export async function proLiveDue(db: Db, now = Date.now()): Promise<boolean> {
  const { count: live } = await db.from('pro_fixtures').select('id', { count: 'exact', head: true }).eq('status', 'live');
  if ((live ?? 0) > 0) return true;
  const { count: soon } = await db.from('pro_fixtures').select('id', { count: 'exact', head: true }).eq('status', 'scheduled')
    .gte('kickoff', new Date(now - 30 * 60_000).toISOString()).lte('kickoff', new Date(now + 5 * 60_000).toISOString());
  return (soon ?? 0) > 0;
}

/** The live matches to read detail for, most important competitions first, at most `max`. */
export async function liveDetailIds(db: Db, items: AfFixtureItem[], leagues: Map<number, LeagueInfo>, max = 100): Promise<{ ids: number[]; skipped: number }> {
  const live = items.filter((it) => leagues.get(it.league.id)?.enabled && parseFixture(it).status === 'live');
  if (!live.length) return { ids: [], skipped: 0 };
  const pairs = [...new Set(live.map((it) => it.league.id))];
  const seasons = await selectAll<{ league_id: number; season: number; coverage: any }>(db, 'pro_seasons', 'league_id,season,coverage', (q) => q.in('league_id', pairs));
  const cov = new Map(seasons.map((s) => [`${s.league_id}|${s.season}`, coverageOf(s.coverage)]));
  const has = (it: AfFixtureItem) => { const c = cov.get(`${it.league.id}|${it.league.season}`) ?? coverageOf(null); return c.events || c.lineups || c.stats; };
  const kept = live.filter(has);
  kept.sort((a, b) => (leagues.get(a.league.id)?.priority ?? 999) - (leagues.get(b.league.id)?.priority ?? 999));
  return { ids: kept.slice(0, max).map((it) => it.fixture.id), skipped: live.length - kept.length };
}

export async function proLive(ctx: JobContext): Promise<void> {
  await withApi(ctx, async (api) => {
    const leagues = await leagueIndex(ctx.db);
    const before = await selectAll<{ id: number }>(ctx.db, 'pro_fixtures', 'id', (q) => q.eq('status', 'live'));
    const res = await api.get<AfFixtureItem>('fixtures', { live: 'all' });
    const r = await storeFixtures(ctx.db, res.response, leagues);
    ctx.inc('live', r.stored);
    // Live a minute ago, not on the list now: finished (or suspended). Ask by id: the final score and a first copy of
    // the detail together, so the match page is complete at full time. Provisional: player ratings settle later, and
    // pro-final-detail reads it again once they have.
    // Detail while the match is played: events, lineups, team stats and player lines, one request per twenty matches
    // (fixtures?ids=), the US scene first. Competitions whose coverage has none of it are left to the score alone (the
    // match page says so). Written provisionally: the final pass at full time reads it again.
    const liveIds = await liveDetailIds(ctx.db, res.response, leagues, Number(ctx.params.live_max ?? 100));
    ctx.inc('live_no_coverage', liveIds.skipped);
    if (liveIds.ids.length) {
      await fetchDetails(ctx, api, liveIds.ids, leagues, 'everyday', { live: true });
      ctx.inc('live_detailed', liveIds.ids.length);
    }
    const nowLive = new Set(res.response.map((it) => it.fixture.id));
    const ended = before.map((b) => b.id).filter((id) => !nowLive.has(id));
    // A final the 10-minute scoreboard stored before this job saw it end never left the live list here: read it the
    // same way while its final is a few minutes old (one request for all of them).
    const seen = ((await kvGet<{ ids: Array<{ id: number; at: number }> }>(ctx.db, ENDED_KEY).catch(() => null))?.ids ?? []).filter((x) => Date.now() - x.at < 30 * 60_000);
    const done = new Set(seen.map((x) => x.id));
    const missed = (await selectAll<{ id: number }>(ctx.db, 'pro_fixtures', 'id', (q) => q.eq('status', 'final').is('detail_fetched_at', null)
      .gte('final_at', new Date(Date.now() - MISSED_FINAL_MS).toISOString()))).map((r) => r.id).filter((id) => !nowLive.has(id) && !ended.includes(id) && !done.has(id));
    const finished = [...ended, ...missed];
    // Each final is read at full time once, whichever way it was noticed.
    if (finished.length || seen.length) await kvSet(ctx.db, ENDED_KEY, { ids: [...seen, ...finished.map((id) => ({ id, at: Date.now() }))].slice(-500) }).catch(() => {});
    let notices: ProNotice[] = [];
    if (finished.length) {
      ctx.inc('ended', ended.length); if (missed.length) ctx.inc('ended_missed', missed.length);
      const touched = await fetchDetails(ctx, api, finished, leagues, 'everyday', { provisional: true });
      await refreshTouched(ctx, touched);
      notices = await noticesFor(ctx.db, finished, leagues);
      // The league table moves with the result: pro-standings picks the league seasons with a final newer than it.
      if (notices.length) await enqueue(ctx.db, 'pro-standings', {});
    }
    // App alerts: every match the live pass stored (their events are written by now, so a goal can name its scorer)
    // and the ones that just finished, read back from pro_fixtures (all competitions, not notify.ts's US scene).
    try {
      const stored = res.response.filter((it) => leagues.get(it.league.id)?.enabled).map((it) => it.fixture.id);
      const n = await observeProFixtures(ctx.db, [...stored, ...finished]);
      if (n) ctx.inc('push_events', n);
    } catch { /* alerts never stop the scores */ }
    // Plaibook syncs the linked clubs now (and anything still waiting from an earlier run goes with it).
    const sent = await notifyPlaibookPro(notices, ctx.db);
    if (notices.length) ctx.note('plaibook', `${sent}: ${notices.length} final${notices.length === 1 ? '' : 's'}`);
  });
}
const MISSED_FINAL_MS = 6 * 60_000;
const ENDED_KEY = 'pro:live_ended';

registerJob('pro-scoreboard', proScoreboard);
registerJob('pro-live', proLive);
