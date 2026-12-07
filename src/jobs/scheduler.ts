// In-process scheduler (replaces Render cron services): once a minute, enqueue the composite jobs whose slot
// comes up. enqueue() dedupes, so overlapping slots never double-queue. The table below is the whole
// schedule; the console reads it (with last/next fire times from scheduler:state), can pause the lot or disable
// one entry (scheduler:paused / scheduler:overrides in college_kv), and the live cadence comes from settings:live.
//   live      — every minute (settings) 11:00–02:00 Eastern in season, only while a game today is unfinished
//   hourly    — every 30 min, Aug–Dec (in season)
//   standings — every 3 h at :15, Aug–Dec (conference standings pages + record verification)
//   nightly   — 08:15 UTC daily
//   weekly    — Tuesdays 15:00 UTC
import type { Db } from '../db/client.js';
import { enqueue } from './runner.js';
import { currentSeason, eastern, inLiveWindow, liveDates } from './seasons.js';
import { pendingLiveCount } from './liveScoreboard.js';
import { proLiveDue } from './pro/scoreboard.js';
import { pushDue } from '../push/send.js';
import { loadConfig } from '../config.js';
import { liveSettings, schedulerOverrides, schedulerPaused, setKv, KV, type LiveSettings } from '../ops/settings.js';
import { log } from '../log.js';

export interface ScheduleClock { m: number; h: number; month: number; dow: number; et: ReturnType<typeof eastern>; live: LiveSettings }
export interface ScheduleEntry {
  job: string;
  label: string;
  /** Plain-words cadence for the console. */
  cadence: string;
  /** Is this UTC minute the entry's slot (in-season gating included)? Pure. */
  due(c: ScheduleClock): boolean;
  /** An extra check that needs the database (the live job only fires while a game is unfinished). */
  gate?(db: Db, now: Date, season: number): Promise<boolean>;
}

const inSeason = (c: ScheduleClock) => c.month >= 8 && c.month <= 12;

export const SCHEDULE: ScheduleEntry[] = [
  { job: 'live', label: 'Live scores and stats', cadence: 'every minute, 11:00–02:00 ET, Aug–Dec, while a game is unfinished', due: (c) => c.m % c.live.scoreboard_every_min === 0 && inLiveWindow(c.et), gate: async (db, now, season) => (await pendingLiveCount(db, season, liveDates(eastern(now)), Math.floor(now.getTime() / 1000))) > 0 },
  { job: 'hourly', label: 'Scores, box scores, aggregates', cadence: 'every 30 minutes, Aug–Dec', due: (c) => (c.m === 0 || c.m === 30) && inSeason(c) },
  { job: 'college-ratings', label: 'College: match ratings', cadence: 'every 30 minutes at :12 and :42, Aug–Dec (finals are rated at once by final-detail)', due: (c) => (c.m === 12 || c.m === 42) && inSeason(c) },
  { job: 'weather', label: 'Weather at kickoff', cadence: 'hourly at :40, Aug–Dec', due: (c) => c.m === 40 && inSeason(c) },
  { job: 'standings', label: 'Standings, polls, record checks', cadence: 'every 3 hours at :15, Aug–Dec', due: (c) => c.m === 15 && c.h % 3 === 0 && inSeason(c) },
  { job: 'nightly', label: 'Nightly crawl', cadence: 'daily 08:15 UTC', due: (c) => c.h === 8 && c.m === 15 },
  { job: 'weekly', label: 'Weekly full re-sync', cadence: 'Tuesdays 15:00 UTC', due: (c) => c.dow === 2 && c.h === 15 && c.m === 0 },
  // Plaibook Live Pro: all year (pro seasons never stop somewhere), only with an API-Football key.
  { job: 'pro-live', label: 'Pro: live scores', cadence: 'every 2 minutes while a pro match is in play (scores, then events, lineups and stats for the matches in play)', due: (c) => c.m % 2 === 1, gate: async (db) => proEnabled() && proLiveDue(db) },
  { job: 'pro-scoreboard', label: 'Pro: today\'s matches', cadence: 'every 10 minutes (yesterday and tomorrow too at :00)', due: (c) => c.m % 10 === 0, gate: async () => proEnabled() },
  { job: 'pro-final-detail', label: 'Pro: match detail', cadence: 'every 15 minutes at :07', due: (c) => c.m % 15 === 7, gate: async () => proEnabled() },
  { job: 'pro-predictions', label: 'Pro: match predictions', cadence: 'every 3 hours at :35 (matches in the next three days)', due: (c) => c.m === 35 && c.h % 3 === 0, gate: async () => proEnabled() },
  { job: 'pro-standings', label: 'Pro: league tables', cadence: 'every 3 hours at :25', due: (c) => c.m === 25 && c.h % 3 === 0, gate: async () => proEnabled() },
  // The bulk crawl (every club, player, squad, total, detail...): planned every 6 h, worked every 10 minutes.
  { job: 'pro-plan', label: 'Pro: plan the crawl', cadence: 'every hour at :20 (clubs found by new fixtures get their squad tasks within the hour); the top and world leagues\' players in full every six hours', due: (c) => c.m === 20, gate: async () => proEnabled() },
  { job: 'pro-crawl', label: 'Pro: crawl', cadence: 'every 10 minutes at :05, until the backfill quota floor', due: (c) => c.m % 10 === 5, gate: async () => proEnabled() },
  { job: 'pro-leaders', label: 'Pro: leader lists', cadence: 'every hour at :32', due: (c) => c.m === 32, gate: async () => proEnabled() },
  { job: 'pro-rank', label: 'Pro: player ranks', cadence: 'daily 07:10 UTC', due: (c) => c.h === 7 && c.m === 10 },
  { job: 'referees', label: 'Referee stats (pro and college)', cadence: 'daily 11:10 UTC', due: (c) => c.h === 11 && c.m === 10 },
  { job: 'pro-catalog', label: 'Pro: competition list', cadence: 'Mondays 06:00 UTC', due: (c) => c.dow === 1 && c.h === 6 && c.m === 0, gate: async () => proEnabled() },
  { job: 'pro-college-link', label: 'Pro: college links', cadence: 'Wednesdays 07:30 UTC', due: (c) => c.dow === 3 && c.h === 7 && c.m === 30 },
  // Other sources, on their own lane: synced daily, then mapped onto API-Football and checked against it.
  { job: 'asa-sync', label: 'Sources: American Soccer Analysis', cadence: 'daily 08:40 UTC', due: (c) => c.h === 8 && c.m === 40 },
  { job: 'source-map', label: 'Sources: match to API-Football', cadence: 'daily 09:10 UTC', due: (c) => c.h === 9 && c.m === 10 },
  { job: 'source-check', label: 'Sources: check against API-Football', cadence: 'daily 09:25 UTC', due: (c) => c.h === 9 && c.m === 25 },
  { job: 'football-data-sync', label: 'Sources: football-data.co.uk results and match stats (Europe)', cadence: 'daily 08:45 UTC', due: (c) => c.h === 8 && c.m === 45 },
  { job: 'football-data-fill', label: 'Sources: football-data match stats onto pro matches', cadence: 'daily 09:45 UTC (after matching)', due: (c) => c.h === 9 && c.m === 45 },
  { job: 'news-feeds', label: 'News: publishers, clubs and federations', cadence: 'every 15 min (:07, :22, :37, :52)', due: (c) => c.m % 15 === 7 },
  // GDELT limits by IP and Render's addresses are shared: one query an hour gives its limit room.
  { job: 'news-gdelt', label: 'News: GDELT (one query, in turn)', cadence: 'every hour at :11', due: (c) => c.m === 11 },
  { job: 'news-schools', label: 'News: school athletics feeds', cadence: 'every hour at :47 (each school every 3 hours in season, daily otherwise)', due: (c) => c.m === 47 },
  { job: 'news-discover', label: 'News: find club and federation feeds', cadence: 'Mondays 10:15 UTC', due: (c) => c.dow === 1 && c.h === 10 && c.m === 15 },
  { job: 'wikidata-sync', label: 'Sources: Wikipedia and Wikidata people (US clubs first)', cadence: 'every hour at :20', due: (c) => c.m === 20 },
  { job: 'wikidata-fill', label: 'Sources: Wikidata people onto pro players', cadence: 'every 6 hours at :50', due: (c) => c.h % 6 === 3 && c.m === 50 },
  { job: 'openfootball-sync', label: 'Sources: openfootball results (MLS, Europe, South America, Mexico)', cadence: 'daily 08:30 UTC', due: (c) => c.h === 8 && c.m === 30 },
  { job: 'wikipedia-sync', label: 'Sources: Wikipedia season tables (US and worldwide)', cadence: 'daily 08:35 UTC (seasons in play; finished seasons once)', due: (c) => c.h === 8 && c.m === 35 },
  { job: 'history-fill', label: 'Sources: MLS history before API-Football', cadence: 'Mondays 09:40 UTC (after the checks)', due: (c) => c.dow === 1 && c.h === 9 && c.m === 40 },
  { job: 'asa-fill', label: 'Sources: season totals where API-Football has none', cadence: 'daily 09:35 UTC (after the checks)', due: (c) => c.h === 9 && c.m === 35 },
  { job: 'results-tables', label: 'Sources: tables from results where none exist', cadence: 'daily 09:55 UTC (after history fill)', due: (c) => c.h === 9 && c.m === 55 },
  // International (national teams), after the Pro sources' morning slots: open sources, then matching, then Elo.
  { job: 'intl-refresh', label: 'International: national teams', cadence: 'daily 10:20 UTC', due: (c) => c.h === 10 && c.m === 20 },
  { job: 'intl-results-sync', label: 'International: results since 1872 (martj42)', cadence: 'daily 10:30 UTC (only when the files changed)', due: (c) => c.h === 10 && c.m === 30 },
  { job: 'intl-wc-sync', label: 'International: World Cups (openfootball)', cadence: 'Mondays 10:40 UTC, daily in June and July', due: (c) => c.h === 10 && c.m === 40 && (c.dow === 1 || c.month === 6 || c.month === 7) },
  { job: 'intl-wcdb-sync', label: 'International: World Cup database (Fjelstul)', cadence: 'Mondays 10:50 UTC', due: (c) => c.dow === 1 && c.h === 10 && c.m === 50 },
  { job: 'intl-caps-sync', label: 'International: caps from Wikipedia careers', cadence: 'daily 11:20 UTC', due: (c) => c.h === 11 && c.m === 20 },
  { job: 'intl-match', label: 'International: match to teams, fixtures and players', cadence: 'daily 11:30 UTC', due: (c) => c.h === 11 && c.m === 30 },
  { job: 'stat-audit', label: 'Data quality: stat audit', cadence: 'daily 12:10 UTC', due: (c) => c.h === 12 && c.m === 10 },
  { job: 'college-elo', label: 'College: Plaibook Elo', cadence: 'daily 10:50 UTC', due: (c) => c.h === 10 && c.m === 50 },
  { job: 'college-sims', label: 'College: season simulations (tournament odds)', cadence: 'every 3 hours at :55, Aug–Dec (after Elo at 10:50 UTC); nothing changes out of season', due: (c) => c.m === 55 && c.h % 3 === 2 && inSeason(c) },
  { job: 'pro-playoff-sims', label: 'Pro: playoff simulations (MLS, NWSL chances by round)', cadence: 'every hour at :45; does nothing unless a US playoff is on', due: (c) => c.m === 45 },
  { job: 'pro-elo', label: 'Pro: Plaibook Elo', cadence: 'daily 11:50 UTC', due: (c) => c.h === 11 && c.m === 50 },
  { job: 'intl-elo', label: 'International: Plaibook Elo', cadence: 'daily 11:40 UTC (when results changed)', due: (c) => c.h === 11 && c.m === 40 },
  { job: 'asa-salaries', label: 'Sources: MLS salaries', cadence: 'Mondays 08:55 UTC', due: (c) => c.dow === 1 && c.h === 8 && c.m === 55 },
  { job: 'pro-photos', label: 'Pro: player headshots (club page, then Commons, then the provider)', cadence: 'daily 09:20 UTC, 1,200 players a run', due: (c) => c.h === 9 && c.m === 20 },
  // App alerts: the score jobs queue push-send themselves when a match changes; this is the backstop for one that
  // could not be queued, and (switch on) the regular run that also prunes old rows.
  { job: 'push-send', label: 'App alerts: send', cadence: 'every minute while alerts are waiting, or while PUSH_ENABLED is on', due: () => true, gate: async (db) => pushDue(db) },
  { job: 'asa-shots', label: 'Sources: shot maps', cadence: 'every 30 minutes at :15 and :45, until every final has its shots', due: (c) => c.m === 15 || c.m === 45 },
];

const proEnabled = () => !!loadConfig().API_FOOTBALL_KEY;

export function clockAt(now: Date, live: LiveSettings): ScheduleClock {
  // Eastern time only when an entry reads it: nextFire walks up to 8 days a minute at a time for every entry, and
  // working out Eastern time for each of those minutes held the whole process (every page of the site) ~12 s a minute.
  const t = new Date(now);
  let et: ScheduleClock['et'] | undefined;
  return { m: t.getUTCMinutes(), h: t.getUTCHours(), month: t.getUTCMonth() + 1, dow: t.getUTCDay(), get et() { return (et ??= eastern(t)); }, live };
}

/** The next minute after `from` at which the entry is due (gate not considered), or null within 8 days. */
export function nextFire(entry: ScheduleEntry, from: Date, live: LiveSettings): Date | null {
  const t = new Date(from); t.setUTCSeconds(0, 0);
  for (let i = 1; i <= 8 * 24 * 60; i++) {
    t.setUTCMinutes(t.getUTCMinutes() + 1);
    if (entry.due(clockAt(t, live))) return new Date(t);
  }
  return null;
}

export interface SchedulerState { tick_at: string; last_fired: Record<string, string>; next: Record<string, string | null>; paused: boolean }

export function startScheduler(db: Db, opts: { signal?: AbortSignal } = {}): void {
  let lastSlot = '';
  const lastFired: Record<string, string> = {};
  // Each entry's next fire, worked out again only once it has passed (or the live settings change).
  // None within 8 days (out of season) is asked again after an hour.
  const nextCache = new Map<string, { at: string | null; live: string; checked: number }>();
  const nextOf = (e: ScheduleEntry, now: Date, live: LiveSettings) => {
    const key = JSON.stringify(live), hit = nextCache.get(e.job);
    if (hit && hit.live === key && (hit.at ? Date.parse(hit.at) > now.getTime() : now.getTime() - hit.checked < 3600_000)) return hit.at;
    const at = nextFire(e, now, live)?.toISOString() ?? null;
    nextCache.set(e.job, { at, live: key, checked: now.getTime() });
    return at;
  };
  const tick = async () => {
    const now = new Date();
    const key = now.toISOString().slice(0, 16); // minute resolution
    if (key === lastSlot) return;
    lastSlot = key;
    const season = currentSeason();
    try {
      let paused: boolean, overrides: Awaited<ReturnType<typeof schedulerOverrides>>, live: LiveSettings;
      try {
        [paused, overrides, live] = await Promise.all([schedulerPaused(db), schedulerOverrides(db), liveSettings(db)]);
      } catch (err) {
        // The settings could not be read: this minute is not spent. The next tick (20 s) tries it again; before, one
        // failed read at 08:15 lost the nightly for the day.
        lastSlot = '';
        throw err;
      }
      const c = clockAt(now, live);
      if (!paused) {
        for (const e of SCHEDULE) {
          // Each entry on its own: one failing gate or enqueue used to skip every entry after it that minute.
          try {
            if (overrides[e.job]?.enabled === false || !e.due(c)) continue;
            if (e.gate && !(await e.gate(db, now, season))) continue;
            await enqueue(db, e.job, { season, scheduled: true });
            lastFired[e.job] = now.toISOString();
          } catch (err) {
            log.warn({ job: e.job, err: err instanceof Error ? err.message : String(err) }, 'scheduler entry failed');
          }
        }
      }
      const state: SchedulerState = { tick_at: now.toISOString(), last_fired: lastFired, next: Object.fromEntries(SCHEDULE.map((e) => [e.job, nextOf(e, now, live)])), paused };
      await setKv(db, KV.schedulerState, state);
    } catch (err) { log.warn({ err: err instanceof Error ? err.message : String(err) }, 'scheduler tick failed'); }
  };
  const timer = setInterval(() => { void tick(); }, 20_000);
  opts.signal?.addEventListener('abort', () => clearInterval(timer));
  log.info('scheduler started (live every minute in game hours, hourly + standings every 3 h in season, nightly 08:15 UTC, weekly Tue 15:00 UTC)');
}
