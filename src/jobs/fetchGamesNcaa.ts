// Fetch NCAA.com game documents for games with a contest id and store them as source='ncaa'.
import { registerJob, type JobContext } from './runner.js';
import { makeFetcher } from './fetcher.js';
import { loadConfig } from '../config.js';
import { GraphqlTransport, NcaaApiTransport, PersistedQueryStore, fetchGameDocs, parseNcaaBoxScore, PersistedQueryNotFoundError, type NcaaGameTransport, type NcaaOp, type PersistedQueryPersistence } from '../sources/ncaa/index.js';
import { kvGet, kvSet, type Db } from '../db/client.js';
import { listGames, statLineCandidates, writeBoxScore, updateGame, type GameRow } from '../db/repos.js';
import { currentSeason, eastern } from './seasons.js';
import type { Fetcher } from '../model.js';
import { log } from '../log.js';

class DbPersistence implements PersistedQueryPersistence {
  constructor(private db: Db) {}
  async load() { return kvGet<Partial<Record<NcaaOp, string>>>(this.db, 'ncaa_persisted_hashes'); }
  async save(h: Record<NcaaOp, string>) { await kvSet(this.db, 'ncaa_persisted_hashes', h); }
}

export function makeTransport(db: Db, fetcher: Fetcher): { transport: NcaaGameTransport; store: PersistedQueryStore } {
  const cfg = loadConfig();
  const store = new PersistedQueryStore(new DbPersistence(db));
  const transport: NcaaGameTransport = cfg.NCAA_API_BASE ? new NcaaApiTransport(fetcher, cfg.NCAA_API_BASE) : new GraphqlTransport(fetcher, store);
  return { transport, store };
}

/** params: { season?, gender?, division?, program?, recent_days?: number, refetch?: boolean, limit?: number, contest_ids?: string[] } */
export async function fetchGamesNcaa(ctx: JobContext): Promise<void> {
  const db = ctx.db;
  const season = Number(ctx.params.season ?? currentSeason());
  const fetcher = makeFetcher(db);
  const { transport, store } = makeTransport(db, fetcher);
  await store.init();
  const wanted = Array.isArray(ctx.params.contest_ids) ? (ctx.params.contest_ids as unknown[]).map(Number).filter(Number.isFinite) : null;
  let games = (await listGames(db, season, (q) => (wanted ? q.in('ncaa_contest_id', wanted) : q.not('ncaa_contest_id', 'is', null)))).filter((g) => (!ctx.params.gender || g.gender === ctx.params.gender) && (!ctx.params.division || g.division === ctx.params.division));
  // game_date is the Eastern calendar day. The UTC date is already tomorrow from 7 or 8 PM Eastern, so an evening
  // game looked like "a past date": asked minutes after full time, its box score (still "in progress" at NCAA.com)
  // was stamped as fetched and not read again until the nightly refetch.
  const today = eastern().date;
  const yesterday = eastern(new Date(Date.now() - 86_400_000)).date;
  if (ctx.params.contest_ids) { const want = new Set((ctx.params.contest_ids as string[]).map(String)); games = games.filter((g) => want.has(String(g.ncaa_contest_id))); }
  else if (ctx.params.recent_days) { const since = new Date(Date.now() - Number(ctx.params.recent_days) * 86400000).toISOString().slice(0, 10); games = games.filter((g) => g.game_date >= since && g.game_date <= today); }
  if (typeof ctx.params.program === 'string') {
    const { data } = await db.from('college_programs').select('id').eq('school_seo', ctx.params.program);
    const ids = new Set((data ?? []).map((r: any) => r.id));
    games = games.filter((g) => (g.home_program_id && ids.has(g.home_program_id)) || (g.away_program_id && ids.has(g.away_program_id)));
  }
  // Only games that should have a final box score: past dates, not already fetched (unless refetch), attempts < 3 for non-final.
  // Games the live job is following are its business until they end (it enqueues this job with contest_ids then).
  games = games.filter((g) => g.game_date <= today && (ctx.params.refetch || !g.ncaa_fetched_at) && (ctx.params.contest_ids ? g.status !== 'cancelled' : g.status !== 'postponed' && g.status !== 'cancelled') && (ctx.params.contest_ids || g.status !== 'live'));
  // A game that cannot be over yet (kickoff plus 100 minutes still ahead) has no final box score to read: on a Saturday
  // every hourly asked NCAA.com about ~600 of the day's games before they started. A kickoff at local midnight is the
  // "time TBA" placeholder, so those are still asked.
  const before = games.length;
  games = games.filter((g) => !notOverYet(g));
  ctx.inc('not_started_skipped', before - games.length);
  if (ctx.params.limit) games = games.slice(0, Number(ctx.params.limit));
  ctx.inc('games_selected', games.length);
  const candCache = new Map<string, Awaited<ReturnType<typeof statLineCandidates>>>();
  for (const g of games) {
    if (await ctx.cancelled()) return;
    try {
      const docs = await fetchGameDocs(transport, String(g.ncaa_contest_id));
      const box = parseNcaaBoxScore(docs, String(g.ncaa_contest_id), g.gender, (g.division ?? 'd1') as 'd1' | 'd2' | 'd3', g.game_date);
      if (box.status !== 'final') {
        // A same-day game that is not over yet is not "fetched": stamping it would hide the final box until a refetch.
        // Nor is a final from last night whose box still reads "in progress": it is asked again, not marked done.
        const stamp = g.game_date < today && !(g.status === 'final' && g.game_date >= yesterday) ? { ncaa_fetched_at: new Date().toISOString() } : {};
        // NCAA.com's box score often still reads "in progress" minutes after its scoreboard says final: a game the
        // scoreboard closed stays final (writing "live" back made the live job close it again and queue final-detail
        // every tick, 2026-10-05).
        await updateGame(db, g.id, { detail_attempts: (g.detail_attempts ?? 0) + 1, ...stamp, status: box.status === 'live' && g.status !== 'final' ? 'live' : g.status, ...(g.detail_attempts >= 2 && daysAgo(g.game_date) > 3 && g.status === 'scheduled' && g.home_score == null ? { status: 'postponed' } : {}) });
        ctx.inc('not_final'); continue;
      }
      for (const pid of [g.home_program_id, g.away_program_id]) if (pid && !candCache.has(pid)) candCache.set(pid, await statLineCandidates(db, pid, season));
      const r = await writeBoxScore(db, { gameId: g.id, source: 'ncaa', homeProgramId: g.home_program_id, awayProgramId: g.away_program_id, box, candidates: candCache, season, createMissing: true, replace: !!g.live_stats_at });
      ctx.inc('boxscores'); ctx.inc('player_rows', r.playerRows); ctx.inc('events', r.events); ctx.inc('boxscore_only_players', r.createdPlayers);
      if (!r.valid) ctx.inc('invalid');
    } catch (err) {
      ctx.inc('errors');
      if (err instanceof PersistedQueryNotFoundError) { ctx.inc('persisted_query_failures'); }
      await updateGame(db, g.id, { detail_attempts: (g.detail_attempts ?? 0) + 1 }).catch(() => {});
      log.warn({ contest: g.ncaa_contest_id, err: err instanceof Error ? err.message : String(err) }, 'ncaa game fetch failed');
    }
    await ctx.heartbeat();
  }
}

/** True when the scoreboard has not closed the game and its kickoff plus 100 minutes is still ahead. */
export function notOverYet(g: { status: string; start_epoch?: number | string | null }, now = Date.now()): boolean {
  if (g.status === 'final' || g.start_epoch == null) return false;
  const start = Number(g.start_epoch) * 1000;
  if (!Number.isFinite(start)) return false;
  const eastern = new Date(start).toLocaleString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false });
  if (eastern === '24:00' || eastern === '00:00') return false;
  return start + 100 * 60_000 > now;
}

function daysAgo(iso: string): number { return (Date.now() - Date.parse(`${iso}T12:00:00Z`)) / 86400000; }

/** Weekly health check: one known contest through the live transport; refreshes hashes on failure. */
registerJob('pq-health', async (ctx) => {
  const fetcher = makeFetcher(ctx.db);
  const { transport, store } = makeTransport(ctx.db, fetcher);
  await store.init();
  try {
    const docs = await fetchGameDocs(transport, '6310566', { skipGamecenter: true });
    const box = parseNcaaBoxScore(docs, '6310566', 'm', 'd1', '2024-10-05');
    ctx.note('status', box.status === 'final' && box.home.players.length > 0 ? 'ok' : 'unexpected');
  } catch (err) {
    ctx.note('status', 'failed'); ctx.note('error', err instanceof Error ? err.message : String(err));
    try { const r = await store.refresh(fetcher); ctx.note('refreshed', r.updated); } catch (e) { ctx.note('refresh_error', e instanceof Error ? e.message : String(e)); }
  }
});

registerJob('fetch-games-ncaa', fetchGamesNcaa);
// The same fetch for the few earlier meetings a match page needs scorers for; it runs on the small side lane so a
// visitor does not wait hours behind the nightly crawl.
registerJob('h2h-detail', fetchGamesNcaa);
export type { GameRow };
