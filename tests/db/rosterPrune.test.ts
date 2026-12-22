import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resetOrderKeys, type Db } from '../../src/db/client.js';
import { playerSeasonsWithAppearances, pruneRoster } from '../../src/db/repos.js';

// An in-memory PostgREST: select / eq / in / gt / or(col.op.val,...) / range / delete().select().
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const deleted: { table: string; ids: unknown[] }[] = [];
  const test = (row: Row, col: string, op: string, val: string) => {
    const v = row[col];
    if (op === 'eq') return String(v) === val;
    if (op === 'gt') return typeof v === 'number' && v > Number(val);
    throw new Error(`op ${op}`);
  };
  const db = {
    rpc: async () => ({ data: {}, error: null }),
    from: (table: string) => {
      const filters: ((r: Row) => boolean)[] = [];
      let del = false; let range: [number, number] | null = null;
      const rows = () => (tables[table] ??= []);
      const q: any = {
        select: () => q,
        delete: () => { del = true; return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        gt: (c: string, v: number) => { filters.push((r) => typeof r[c] === 'number' && (r[c] as number) > v); return q; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return q; },
        or: (expr: string) => { const parts = expr.split(',').map((p) => p.split('.')); filters.push((r) => parts.some(([c, op, val]) => test(r, c!, op!, val!))); return q; },
        range: (a: number, b: number) => { range = [a, b]; return q; },
        order: () => q,
        then: (res: (v: unknown) => void) => {
          const hit = rows().filter((r) => filters.every((f) => f(r)));
          if (del) { tables[table] = rows().filter((r) => !hit.includes(r)); deleted.push({ table, ids: hit.map((r) => r.id) }); return res({ data: hit, error: null }); }
          res({ data: range ? hit.slice(range[0], range[1] + 1) : hit, error: null });
        },
      };
      return q;
    },
  } as unknown as Db;
  return { db, deleted, tables };
}

const P = 'prog'; const S = 2026;
const ps = (id: string, source = 'site_json', program = P, season = S) => ({ id, program_id: program, season, source });

describe('pruneRoster', () => {
  beforeEach(() => resetOrderKeys());

  it('removes the season\'s roster rows the read no longer lists, never a player who played', async () => {
    const listed = Array.from({ length: 11 }, (_, i) => `cur${i}`);
    const { db, deleted, tables } = fakeDb({
      college_player_seasons: [
        ...listed.map((id) => ps(id)),
        ps('stale'),                      // last season's player read off the undated page: no games
        ps('dnp'),                        // a box score line, did not play
        ps('played'),                     // played this season, then left the roster page
        ps('scorer'),                     // only an assist in the events
        ps('schoolLine'),                 // the school's season table has him with games
        ps('zeroSchoolLine'),             // the school's table lists him with 0 games
        ps('pinned'),                     // an identity override by hand
        ps('boxOnly', 'boxscore_only'),   // from box scores, never a roster row
        ps('otherProgram', 'site_json', 'other'),
        ps('lastSeason', 'site_json', P, 2025),
      ],
      college_game_player_stats: [
        { player_season_id: 'dnp', participated: false, starter: false, minutes: 0 },
        { player_season_id: 'played', participated: true, starter: false, minutes: 12 },
      ],
      college_game_events: [{ player_season_id: 'cur1', assist_player_season_id: 'scorer' }],
      college_site_season_stats: [{ player_season_id: 'schoolLine', gp: 3, minutes: 0 }, { player_season_id: 'zeroSchoolLine', gp: 0, minutes: 0 }],
      college_identity_overrides: [{ player_season_id: 'pinned' }],
    });
    const out = await pruneRoster(db, P, S, new Set(listed));
    expect(out).toEqual({ pruned: 3, kept: 4, refused: false });
    expect(deleted.flatMap((d) => d.ids).sort()).toEqual(['dnp', 'stale', 'zeroSchoolLine']);
    const left = tables.college_player_seasons!.map((r) => r.id);
    for (const id of [...listed, 'played', 'scorer', 'schoolLine', 'pinned', 'boxOnly', 'otherProgram', 'lastSeason']) expect(left).toContain(id);
  });

  it('nothing to remove: no delete at all', async () => {
    const { db, deleted } = fakeDb({ college_player_seasons: [ps('a'), ps('b')] });
    expect(await pruneRoster(db, P, S, new Set(['a', 'b']))).toEqual({ pruned: 0, kept: 0, refused: false });
    expect(deleted).toEqual([]);
  });

  it('refuses when it would remove more rows than the read listed (a page listing another team)', async () => {
    const stale = Array.from({ length: 13 }, (_, i) => ps(`old${i}`));
    const listed = Array.from({ length: 12 }, (_, i) => `new${i}`);
    const { db, deleted } = fakeDb({ college_player_seasons: [...stale, ...listed.map((id) => ps(id))] });
    expect(await pruneRoster(db, P, S, new Set(listed))).toMatchObject({ pruned: 0, refused: true });
    expect(deleted).toEqual([]);
  });

  it('appearances: a start, minutes, a goal, a ranking or a rated line count; a DNP line does not', async () => {
    const { db } = fakeDb({
      college_game_player_stats: [{ player_season_id: 'starter', participated: false, starter: true, minutes: 0 }, { player_season_id: 'dnp', participated: false, starter: false, minutes: 0 }],
      college_game_events: [{ player_season_id: 'goal', assist_player_season_id: null }],
      college_rankings: [{ player_season_id: 'ranked' }],
      college_player_ratings: [{ player_season_id: 'rated', starter: false, minutes: 30 }, { player_season_id: 'benched', starter: false, minutes: 0 }],
      college_player_season_stats: [{ player_season_id: 'gp', gp: 2 }, { player_season_id: 'gp0', gp: 0 }],
    });
    const out = await playerSeasonsWithAppearances(db, ['starter', 'dnp', 'goal', 'ranked', 'rated', 'benched', 'gp', 'gp0', 'none']);
    expect([...out].sort()).toEqual(['goal', 'gp', 'ranked', 'rated', 'starter']);
  });
});

describe('the site sync prunes only on a complete read of the current season', () => {
  it('passes isFullSeasonRead to writeRoster and counts a page of another season apart from an empty one', () => {
    const src = readFileSync(new URL('../../src/jobs/syncSite.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/writeRoster\([^;]*\{ prune: isFullSeasonRead\(roster, season\) \}\)/);
    expect(src).toMatch(/roster\.otherSeason != null\) ctx\.inc\('rosters_other_season'\)/);
    const repos = readFileSync(new URL('../../src/db/repos.ts', import.meta.url), 'utf8');
    expect(repos).toMatch(/opts\.prune && playerSeasonIds\.size >= MIN_FULL_ROSTER \? await pruneRoster/);
  });
});
