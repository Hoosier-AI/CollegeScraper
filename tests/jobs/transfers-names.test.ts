// deriveTransfers reads same-name players in groups (2026-12-22), and still links a hinted player to the earlier one.
import { describe, it, expect } from 'vitest';
import { deriveTransfers } from '../../src/jobs/transfers.js';

const cur = { id: 'ps2', player_id: 'new', program_id: 'B', season: 2026, previous_school: 'Alpha College', hometown_raw: 'Reno, Nev.', high_school: 'Reno High', source: 'site', college_players: { first_name: 'Sam', last_name: 'Doe', name_key: 'doe|sam' } };
const old = { id: 'ps1', player_id: 'old', program_id: 'A', season: 2025, previous_school: null, hometown_raw: 'Reno, Nev.', high_school: 'Reno High', source: 'site' };

function fakeDb(calls: { table: string; op: string; arg?: unknown }[]) {
  const answer = (table: string, op: string, f: Record<string, unknown>) => {
    if (op !== 'select') return { data: null, error: null };
    if (table === 'college_player_seasons') return f.head ? { data: null, error: null, count: 0 } : { data: f.season === 2026 ? [cur] : [], error: null };
    if (table === 'college_schools') return { data: [{ seo: 'alpha', name: 'Alpha', long_name: 'Alpha College' }, { seo: 'beta', name: 'Beta', long_name: null }], error: null };
    if (table === 'college_programs') return { data: [{ id: 'A', school_seo: 'alpha', gender: 'm', name: 'Alpha' }, { id: 'B', school_seo: 'beta', gender: 'm', name: 'Beta' }], error: null };
    if (table === 'college_players') return { data: [{ ...cur.college_players, college_player_seasons: [old, { ...old, id: 'ps0', program_id: 'B' }] }], error: null };
    return { data: [], error: null };
  };
  return { from: (table: string) => {
    let op = 'select'; const f: Record<string, unknown> = {};
    const b: any = new Proxy({}, { get: (_t, k: string) => {
      if (k === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(answer(table, op, f)).then(ok);
      return (...args: any[]) => {
        if (['update', 'delete', 'upsert'].includes(k)) { op = k; calls.push({ table, op, arg: args[0] }); }
        if (k === 'select' && args[1]?.head) f.head = true;
        if (k === 'eq') f[args[0]] = args[1];
        if (k === 'in') calls.push({ table, op: 'in', arg: args[1] });
        return b;
      };
    } });
    return b;
  } } as any;
}

describe('deriveTransfers by previous school', () => {
  it('asks for the names once and links the earlier player', async () => {
    const calls: { table: string; op: string; arg?: any }[] = [];
    await deriveTransfers({ db: fakeDb(calls), inc: () => {} } as any, 2026);
    expect(calls.filter((c) => c.table === 'college_players' && c.op === 'in').map((c) => c.arg)).toEqual([['doe|sam']]);
    expect(calls.find((c) => c.table === 'college_player_seasons' && c.op === 'update')?.arg).toMatchObject({ player_id: 'old' });
    expect(calls.find((c) => c.table === 'college_transfers' && c.op === 'upsert')?.arg).toMatchObject([{ player_id: 'old', from_program_id: 'A', to_program_id: 'B', from_season: 2025, to_season: 2026 }]);
  });
});
