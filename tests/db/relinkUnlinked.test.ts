import { beforeEach, describe, expect, it } from 'vitest';
import { resetOrderKeys, type Db } from '../../src/db/client.js';
import { relinkUnlinkedLines } from '../../src/db/repos.js';

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>) {
  return {
    rpc: async () => ({ data: {}, error: null }),
    from: (table: string) => {
      const filters: ((r: Row) => boolean)[] = []; let patch: Row | null = null; let range: [number, number] | null = null;
      const q: any = {
        select: () => q, order: () => q,
        update: (p: Row) => { patch = p; return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
        not: (c: string, _op: string, v: unknown) => { filters.push((r) => (r[c] ?? null) !== v); return q; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return q; },
        range: (a: number, b: number) => { range = [a, b]; return q; },
        then: (res: (v: unknown) => void) => {
          const hit = tables[table]!.filter((r) => filters.every((f) => f(r)));
          if (patch) hit.forEach((r) => Object.assign(r, patch));
          res({ data: range ? hit.slice(range[0], range[1] + 1) : hit, error: null });
        },
      };
      return q;
    },
  } as unknown as Db;
}
const line = (key: string, first: string, last: string, jersey: number, extra: Row = {}): Row => ({ game_id: 'g', program_id: 'p', source: 'site', source_key: key, player_season_id: null, first_name: first, last_name: last, jersey, position: null, ...extra });
const roster = (id: string, first: string, last: string, jersey: number): Row => ({ id, program_id: 'p', season: 2026, jersey, college_players: { first_name: first, last_name: last, name_key: `${last}|${first}`.toLowerCase() } });
const setup = () => ({
  college_games: [{ id: 'g', season: 2026, status: 'final', source_of_truth: 'site' }, { id: 'old', season: 2025, status: 'final', source_of_truth: 'site' }],
  college_player_seasons: [roster('ada', 'Ada', 'Stone', 9), roster('bea', 'Bea', 'Marsh', 4)],
  college_game_player_stats: [
    line('1', 'Ada', 'Stone', 9),
    line('2', 'Bea', 'Marsh', 4),                                  // Bea already has a line in this game
    line('3', 'Bea', 'Marsh', 4, { player_season_id: 'bea' }),
    line('4', 'Gone', 'Benchwarmer', 30),                          // left the team
    line('5', 'Ada', 'Stone', 9, { source: 'ncaa' }),              // not the game's truth source
    line('6', 'Ada', 'Stone', 9, { game_id: 'old' }),              // another season
  ],
});

describe('relinkUnlinkedLines', () => {
  beforeEach(() => resetOrderKeys());
  it('links a line back to its player, and leaves clashes, leavers, other sources and seasons alone', async () => {
    const t = setup();
    expect(await relinkUnlinkedLines(fakeDb(t), 2026)).toEqual({ lines: 3, relinked: 1, noMatch: 1, clash: 1, programs: ['p'] });
    expect(t.college_game_player_stats.map((l) => l.player_season_id)).toEqual(['ada', null, 'bea', null, null, null]);
  });
  it('dry run writes nothing', async () => {
    const t = setup();
    expect((await relinkUnlinkedLines(fakeDb(t), 2026, { dryRun: true })).relinked).toBe(1);
    expect(t.college_game_player_stats[0]!.player_season_id).toBeNull();
  });
});
