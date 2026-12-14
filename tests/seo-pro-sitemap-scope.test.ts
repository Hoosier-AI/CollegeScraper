// The pro sitemaps: paged past PostgREST's 1,000-row cap, and limited to the US pro + top-five leagues (scope.ts).
import { describe, it, expect } from 'vitest';
import { selectRange } from '../src/db/client.js';
import { DbProSeoData } from '../src/seo/pro/data.js';
import { SITEMAP_LEAGUES, SITEMAP_LEAGUE_IDS, firstSitemapSeason } from '../src/seo/pro/scope.js';

/** A query whose .range() answers at most 1,000 rows, like PostgREST. */
const capped = (total: number) => () => ({
  range: async (from: number, to: number) => {
    const n = Math.max(0, Math.min(to, total - 1, from + 999) - from + 1);
    return { data: Array.from({ length: n }, (_, i) => ({ id: from + i })), error: null };
  },
});

describe('pro sitemap paging', () => {
  it('selectRange reads a 40,000-row slice 1,000 at a time (a bare .range stopped at 1,000)', async () => {
    const rows = await selectRange<{ id: number }>(capped(2_500), 0, 40_000, 'test');
    expect(rows).toHaveLength(2_500);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2_500);
    const second = await selectRange<{ id: number }>(capped(45_000), 40_000, 40_000, 'test');
    expect(second).toHaveLength(5_000);
    expect(second[0]!.id).toBe(40_000);
  });
});

describe('pro sitemap scope', () => {
  it('lists the US pro leagues and the top five, each once', () => {
    expect(new Set(SITEMAP_LEAGUE_IDS).size).toBe(SITEMAP_LEAGUE_IDS.length);
    for (const slug of ['usa-major-league-soccer', 'usa-nwsl-women', 'usa-usl-championship', 'england-premier-league', 'spain-la-liga', 'germany-bundesliga', 'italy-serie-a', 'france-ligue-1']) {
      expect(SITEMAP_LEAGUES.some((l) => l.slug === slug)).toBe(true);
    }
    for (const slug of ['usa-usl-league-two', 'usa-npsl', 'usa-wpsl', 'usa-nisa']) expect(SITEMAP_LEAGUES.some((l) => l.slug === slug)).toBe(false);
  });

  it('match files cover the last three seasons and never read older years', async () => {
    const now = () => new Date('2026-12-14T12:00:00Z');
    expect(firstSitemapSeason(now())).toBe(2024);
    const noDb = new Proxy({}, { get: () => { throw new Error('no read expected'); } });
    const d = new DbProSeoData(noDb as never, now);
    expect(await d.matchYears()).toEqual([2026, 2025, 2024]);
    expect(await d.countMatches(2023)).toBe(0);
    expect(await d.matches(2010, 0, 40_000)).toEqual([]);
  });
});
