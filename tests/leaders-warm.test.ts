// The leader lists are kept ready (src/ui/leadersWarm.ts), and /leaders reads its lists together and only once.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as queries from '../src/ui/queries.js';
import { makeExtraSeo, leadersQuery } from '../src/seo/extra.js';
import { forgetMemo } from '../src/pro/memo.js';
import { leaderWarmPaths, pageWarmPaths, LEADERS_STALE_MS, WARM_EVERY_MS, warmLeaders } from '../src/ui/leadersWarm.js';

vi.mock('../src/ui/queries.js', async (load) => ({ ...(await load<typeof queries>()), leaders: vi.fn() }));
const leaders = vi.mocked(queries.leaders);
const never = new AbortController().signal;

describe('/leaders data', () => {
  beforeEach(() => { forgetMemo('seo:leaders'); leaders.mockReset(); });
  it('reads the six default lists together, in page order, and keeps them', async () => {
    let open = 0, most = 0;
    leaders.mockImplementation(async (_db, o) => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 5)); open--; return { stat: o.stat!, rows: [], total: 0, limit: 25, offset: 0, min_sample: null }; });
    const seo = makeExtraSeo({} as never);
    const d = await seo.leaders(2026);
    expect(most).toBe(6);
    expect(d.lists.map((l) => `${l.gender} ${l.stat}`)).toEqual(['m goals', 'm assists', 'm points', 'w goals', 'w assists', 'w points']);
    await seo.leaders(2026);
    expect(leaders).toHaveBeenCalledTimes(6);
    await seo.leaders(2026, leadersQuery({ stat: 'gaa', division: 'd1', gender: 'w' }));
    await seo.leaders(2025);
    expect(leaders).toHaveBeenCalledTimes(13);
  });
  it('does not keep a failed read', async () => {
    leaders.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ stat: 'goals', rows: [], total: 0, limit: 50, offset: 0, min_sample: null });
    const seo = makeExtraSeo({} as never), lq = leadersQuery({ stat: 'goals', gender: 'm' });
    await expect(seo.leaders(2026, lq)).rejects.toThrow('down');
    expect((await seo.leaders(2026, lq)).lists).toHaveLength(1);
  });
});

describe('warming', () => {
  it('covers the page, its linked lists and the app reads, each once', () => {
    const p = leaderWarmPaths(2026);
    expect(new Set(p).size).toBe(p.length);
    expect(p).toContain('/leaders');
    expect(p).toContain('/leaders?stat=gaa&division=d1&gender=w');
    expect(p).toContain('/api/leaders?season=2026&gender=m&kind=player&stat=goals&min_minutes=0&limit=100&offset=0');
    expect(WARM_EVERY_MS + p.length * 5000).toBeLessThan(LEADERS_STALE_MS);
  });
  it('goes one at a time, survives a failure and stops when told', async () => {
    const all = leaderWarmPaths(2026).length + pageWarmPaths(2026).length;
    let n = 0;
    expect(await warmLeaders(async () => { if (++n === 2) throw new Error('x'); }, 2026, never, 0)).toBe(all - 1);
    const c = new AbortController();
    expect(await warmLeaders(async () => { c.abort(); }, 2026, c.signal, 0)).toBe(1);
  });
});
