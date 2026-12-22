// Keeps the college leader lists ready. One list sorts every player of the season (about a second in the database), so
// a list nobody had opened lately made its visitor wait. The common ones are asked for once an hour, a list at a time,
// and an answer up to LEADERS_STALE_MS old is served at once while a new one loads (src/pro/memo.ts).
import { LEADER_LINK_STATS, leaderLinkPaths } from '../seo/statNames.js';

/** Longer than WARM_EVERY_MS plus one round, so a warmed list never runs out between rounds. */
export const LEADERS_STALE_MS = 3 * 3600_000;
export const WARM_EVERY_MS = 3600_000;
const GAP_MS = 1500;

/** What the app asks /api/leaders for: the same parameters in the same order as ui/src/pages/rankings/LeadersView.tsx
 *  and ui/src/pages/home/LeadersPanel.tsx, because the cache key is the query as sent. */
export function leaderWarmPaths(season: number): string[] {
  const api = (['m', 'w'] as const).flatMap((g) => [
    ...LEADER_LINK_STATS.map((s) => `/api/leaders?season=${season}&gender=${g}&kind=player&stat=${s}&min_minutes=0&limit=100&offset=0`),
    `/api/leaders?season=${season}&gender=${g}&kind=team&stat=w&min_minutes=0&limit=100&offset=0`,
    `/api/leaders?season=${season}&gender=${g}&stat=points&limit=5`,
  ]);
  return ['/leaders', ...api, ...leaderLinkPaths()];
}

/** The other busy pages whose first reader waited 1-3 s for a season's worth of rows (2026-12-22), and what their app
 *  pages ask for as they open. Everything here is kept in the process by the route or the query behind it. */
export function pageWarmPaths(season: number): string[] {
  const api = (['m', 'w'] as const).flatMap((g) => [
    `/api/transfers?season=${season}&gender=${g}&limit=50&offset=0`,
    `/api/programs?season=${season}&gender=${g}`,
    `/api/intl/rankings?gender=${g}`,
    `/api/pro/referees?gender=${g}`,
    ...['d1', 'd2', 'd3'].flatMap((d) => [`/api/records?season=${season}&gender=${g}&division=${d}`, `/api/team-of-the-week?season=${season}&gender=${g}&division=${d}`]),
  ]);
  return ['/players', '/transfers', '/team-of-the-week', '/rankings', '/teams', '/pro/players', '/pro/leaders', '/pro/teams', '/pro/rankings', '/pro/referees', '/referees', ...api];
}

/** One round: each path in turn with a pause after it, because a kept answer returns at once and reloads behind. */
export async function warmLeaders(get: (path: string) => Promise<unknown>, season: number, signal: AbortSignal, gap = GAP_MS): Promise<number> {
  let done = 0;
  for (const path of [...pageWarmPaths(season), ...leaderWarmPaths(season)]) {
    if (signal.aborted) break;
    try { await get(path); done++; } catch { /* the next round asks again */ }
    await new Promise((r) => setTimeout(r, gap).unref());
  }
  return done;
}
