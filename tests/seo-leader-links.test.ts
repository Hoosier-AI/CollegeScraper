// /leaders links to every linked leader list, and core.xml lists them, so crawlers can reach each one (2026-12-21).
import { describe, it, expect } from 'vitest';
import { DEFAULT_LEADERS, leadersBody, leadersQuery, leadersQueryString } from '../src/seo/extra.js';
import { LEADER_LINK_SCOPES, LEADER_LINK_STATS, leaderLinkPaths } from '../src/seo/statNames.js';
import { PLAYER_STATS } from '../src/ui/queries.js';
import { Sitemaps } from '../src/seo/sitemaps.js';
import { FixtureSeoData } from './helpers/seoFixtures.js';

const ctx = { baseUrl: 'https://www.plaibook.live', currentSeason: 2026 };
const BASE = 'https://www.plaibook.live';

describe('leader link lists', () => {
  it('are 54 distinct paths, each already in canonical form and a real stat', () => {
    const paths = leaderLinkPaths();
    expect(paths).toHaveLength(LEADER_LINK_STATS.length * LEADER_LINK_SCOPES.length);
    expect(new Set(paths).size).toBe(paths.length);
    for (const st of LEADER_LINK_STATS) expect(PLAYER_STATS).toContain(st);
    for (const p of paths) {
      const qs = p.split('?')[1]!;
      const lq = leadersQuery(Object.fromEntries(new URLSearchParams(qs)));
      expect(lq.stat).not.toBeNull();
      expect(leadersQueryString(lq)).toBe(qs);
    }
  });
  it('appear on the default page and on a filtered page', () => {
    const def = leadersBody({ season: 2026, query: DEFAULT_LEADERS, lists: [], slugs: new Map() }, ctx);
    expect(def).toContain('More leader lists');
    expect(def).toContain('href="/leaders?stat=gaa&amp;division=d1&amp;gender=w"');
    expect(def).toContain('Goals against average');
    const filtered = leadersBody({ season: 2026, query: leadersQuery({ stat: 'goals', division: 'd2', gender: 'm' }), lists: [], slugs: new Map() }, ctx);
    expect(filtered).toContain('href="/leaders?stat=shutouts&amp;division=d3&amp;gender=m"');
  });
  it('are listed in core.xml, escaped', async () => {
    const core = await new Sitemaps(new FixtureSeoData(), BASE).get('/sitemaps/core.xml');
    expect(core).toContain(`<loc>${BASE}/leaders?stat=gaa&amp;division=d1&amp;gender=w</loc>`);
    expect(core?.match(/\/leaders\?stat=/g)).toHaveLength(54);
  });
});
