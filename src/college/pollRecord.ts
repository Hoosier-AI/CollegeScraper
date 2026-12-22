// The W-L-T printed beside each team in a United Soccer Coaches poll is USC's own figure, frozen when the poll came
// out, and it can lag: the 2026 men's final poll (2026-12-15) printed Oregon St. 14-4-6 after they won the final on
// 2026-12-14 (15-4-6 on the team page and NCAA.com), Wisconsin 10-4-4 for 11-4-4, Marshall a loss short. So the latest
// poll of each list shows the team's record as the team page has it (college_team_season_stats), and older polls keep
// the record USC printed that week. USC's figure is not the official one either way: the women's final poll printed
// Ohio St. 17-3-2 (a win more than the school's 16-3-2 over 21 games, which NCAA.com's .810 win percentage confirms)
// and MIT 20-2-1 (without its two NCAA tournament games; the school has 21-3-1). Ours matched the schools in both, so
// ours wins whenever we have one.
import type { Db } from '../db/client.js';
import { selectIn } from '../db/client.js';

export interface Wlt { w: number | null; l: number | null; t: number | null }

/** The record to show beside a team in the latest poll: ours (the team page's), else USC's own. A row USC printed no
 *  record for (others receiving votes) stays without one. */
export function latestPollRecord(printed: string | null | undefined, ours: Wlt | null | undefined): string | null {
  const p = printed ?? null;
  if (p == null || !ours || ours.w == null || ours.l == null || ours.t == null) return p;
  return `${ours.w}-${ours.l}-${ours.t}`;
}

/** Each team's season record as its team page shows it. */
export async function teamRecords(db: Db, season: number, programIds: (string | null | undefined)[]): Promise<Map<string, Wlt>> {
  const ids = [...new Set(programIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const rows = await selectIn<any>(db, 'college_team_season_stats', 'program_id,w,l,t', 'program_id', ids, (q) => q.eq('season', season));
  return new Map(rows.map((r) => [r.program_id as string, { w: r.w ?? null, l: r.l ?? null, t: r.t ?? null }]));
}

/** Rows of the latest poll with each team's current record (latestPollRecord). A failed read keeps USC's records. */
export async function withLatestPollRecords<T extends { program_id?: string | null; record?: string | null }>(db: Db, season: number, rows: T[]): Promise<T[]> {
  const records = await teamRecords(db, season, rows.map((r) => r.program_id)).catch(() => new Map<string, Wlt>());
  if (!records.size) return rows;
  return rows.map((r) => {
    const record = latestPollRecord(r.record, r.program_id ? records.get(r.program_id) : null);
    return record === (r.record ?? null) ? r : { ...r, record };
  });
}
