import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Fetcher, HttpResponseLike, Roster, RosterPlayer, SiteContext } from '../../src/model.js';
import { isFullSeasonRead, MIN_FULL_ROSTER, namesOtherSeason, seasonFromLabel, sidearmRosterPageSeason, wmtRosterPageSeason } from '../../src/sources/sites/rosterSeason.js';
import { sidearmAdapter } from '../../src/sources/sites/sidearm/index.js';
import { decodeNuxtData } from '../../src/sources/sites/sidearm/devalue.js';
import { parseWmtRoster, wmtAdapter } from '../../src/sources/sites/wmt/index.js';
import { FakeFetcher, fixture } from '../helpers/fakeFetcher.js';

// The undated roster page between the July 1 season flip and the school publishing its new roster shows last season's
// squad; it must not be stored as the new season. The clock is July 2026: 2026 is the season in play.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-07-20T12:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });

const ctx: SiteContext = { host: 'gomason.com', baseUrl: 'https://gomason.com', gender: 'm', season: 2026, sportSlug: 'mens-soccer', sportId: 6, teamSlug: null };

const player = (i: number): RosterPlayer => ({ sourceKey: String(i), sitePlayerId: String(i), firstName: `First${i}`, lastName: `Last${i}`, jersey: i, positionRaw: 'M', classRaw: null, heightRaw: null, weightLb: null, hometownRaw: null, highSchool: null, previousSchool: null, major: null, isCaptain: false, headshotUrl: null, bioUrl: null });
const squad = (n: number) => Array.from({ length: n }, (_, i) => player(i + 1));
const legacyPage = (title: string, n = 2) => `<html><head><title>\r\n\t${title} - Example University Athletics\r\n</title><meta property="og:title" content="${title.replace(/'/g, '&#39;')}"></head><body><ul>${
  Array.from({ length: n }, (_, i) => `<li class="sidearm-roster-player"><div class="sidearm-roster-player-name"><span class="sidearm-roster-player-jersey-number">${i + 1}</span><h3><a href="/sports/mens-soccer/roster/p-${i}/${100 + i}">Player ${String.fromCharCode(65 + i)}${i}</a></h3></div></li>`).join('')}</ul><svg><title>Sidearm Sports, opens a new window</title></svg></body></html>`;

describe('the season a page names', () => {
  it('reads the first year of a label', () => {
    expect(seasonFromLabel("2026 Men's Soccer Roster")).toBe(2026);
    expect(seasonFromLabel('2026-27')).toBe(2026);
    expect(seasonFromLabel("Men's Soccer 2025-2026 Roster")).toBe(2025);
    expect(seasonFromLabel(2024)).toBe(2024);
    expect(seasonFromLabel("Men's Soccer Roster")).toBeNull();
    expect(seasonFromLabel('120034')).toBeNull();
    expect(seasonFromLabel(null)).toBeNull();
  });

  it('Sidearm: the season picker, else a title about a roster (recorded legacy page names 2026)', () => {
    expect(sidearmRosterPageSeason(fixture('sidearm/gomason-m-roster-legacy.html'))).toBe(2026);
    expect(sidearmRosterPageSeason(legacyPage("2025-26 Women's Soccer Roster"))).toBe(2025);
    // The selected picker entry wins over a title.
    expect(sidearmRosterPageSeason(`<title>2026 Men's Soccer Roster</title><select id="sidearm-roster-select-season"><option value="/sports/mens-soccer/roster/2026">2026 Men's Soccer Roster</option><option selected value="/sports/mens-soccer/roster/2025">2025 Men's Soccer Roster</option></select>`)).toBe(2025);
    expect(sidearmRosterPageSeason('<title>Example University Athletics</title>')).toBeNull();
    expect(sidearmRosterPageSeason('<title>2026 Football Schedule</title>')).toBeNull();
    expect(sidearmRosterPageSeason('')).toBeNull();
  });

  it('WMT: the roster entry\'s season in the page state ("2026-27")', () => {
    const html = fixture('wmt/virginia-msoc-roster.html');
    expect(wmtRosterPageSeason(decodeNuxtData(html), html)).toBe(2026);
    expect(parseWmtRoster(html, 'https://virginiasports.com/sports/msoc/roster')).toMatchObject({ season: 2026, dated: false });
    expect(wmtRosterPageSeason(null, '<meta property="og:title" content="Men\'s Soccer 2025-26">')).toBe(2025);
  });

  it('another season is only a mismatch when the page names one', () => {
    expect(namesOtherSeason(2025, 2026)).toBe(true);
    expect(namesOtherSeason(2027, 2026)).toBe(true);
    expect(namesOtherSeason(2026, 2026)).toBe(false);
    expect(namesOtherSeason(null, 2026)).toBe(false);
  });
});

describe('a complete read (the only one that removes players)', () => {
  const r = (over: Partial<Roster>): Roster => ({ players: squad(MIN_FULL_ROSTER), coaches: [], sourceUrl: 'u', ...over });
  it('needs the current season, 11 named players and a confirmed season', () => {
    expect(isFullSeasonRead(r({ dated: true }), 2026)).toBe(true);
    expect(isFullSeasonRead(r({ dated: true, season: 2026 }), 2026)).toBe(true);
    expect(isFullSeasonRead(r({ dated: false, season: 2026 }), 2026), 'the undated page naming this season').toBe(true);
    expect(isFullSeasonRead(r({ dated: false }), 2026), 'the undated page naming no season').toBe(false);
    expect(isFullSeasonRead(r({}), 2026)).toBe(false);
    expect(isFullSeasonRead(r({ dated: true, season: 2027 }), 2026), 'a dated address showing another season').toBe(false);
    expect(isFullSeasonRead(r({ dated: true, players: squad(10) }), 2026)).toBe(false);
    expect(isFullSeasonRead(r({ dated: true, players: [...squad(10), { ...player(99), firstName: '', lastName: '' }] }), 2026), 'nameless rows do not count').toBe(false);
    expect(isFullSeasonRead(r({ dated: true }), 2025), 'a past season').toBe(false);
  });
});

describe('Sidearm roster(): another season is never stored as this one', () => {
  const NO_JSON = { match: /\/api\/v2\/Rosters/, status: 404 };
  it('the undated page still showing last season is skipped: an empty roster, not a failure', async () => {
    const f = new FakeFetcher([NO_JSON, { match: 'https://gomason.com/sports/mens-soccer/roster/2026', status: 404 }, { match: 'https://gomason.com/sports/mens-soccer/roster', body: legacyPage("2025 Men's Soccer Roster", 20) }]);
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r.players).toHaveLength(0);
    expect(r.otherSeason).toBe(2025);
    expect(f.calls).toContain('https://gomason.com/sports/mens-soccer/roster');
  });

  it('the undated page naming this season is read, marked undated with its season', async () => {
    const f = new FakeFetcher([NO_JSON, { match: 'https://gomason.com/sports/mens-soccer/roster/2026', status: 404 }, { match: 'https://gomason.com/sports/mens-soccer/roster', body: legacyPage("2026 Men's Soccer Roster", 12) }]);
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r.players).toHaveLength(12);
    expect(r).toMatchObject({ season: 2026, dated: false });
    expect(isFullSeasonRead(r, 2026)).toBe(true);
  });

  it('the undated page naming no season keeps the old behaviour (read, never prunes)', async () => {
    const page = legacyPage('x', 12).replace(/<title>[\s\S]*?<\/title><meta[^>]*>/, '<title>Example Athletics</title>');
    const f = new FakeFetcher([NO_JSON, { match: 'https://gomason.com/sports/mens-soccer/roster/2026', status: 404 }, { match: 'https://gomason.com/sports/mens-soccer/roster', body: page }]);
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r.players).toHaveLength(12);
    expect(r).toMatchObject({ season: null, dated: false });
    expect(isFullSeasonRead(r, 2026)).toBe(false);
  });

  it('the recorded legacy page (embedded roster, 2026) is this season\'s from its dated address', async () => {
    const f = new FakeFetcher([NO_JSON, { match: 'https://gomason.com/sports/mens-soccer/roster/2026', file: 'sidearm/gomason-m-roster-legacy.html' }]);
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r.players.length).toBeGreaterThanOrEqual(MIN_FULL_ROSTER);
    expect(r).toMatchObject({ season: 2026, dated: true });
    expect(f.calls).not.toContain('https://gomason.com/sports/mens-soccer/roster');
  });

  it('a JSON feed answering ?season= with last season falls through to the pages', async () => {
    const json = JSON.parse(fixture('sidearm/duke-roster-2025.json')) as Record<string, unknown>;
    const f = new FakeFetcher([{ match: /\/api\/v2\/Rosters/, body: JSON.stringify(json) }, { match: 'https://gomason.com/sports/mens-soccer/roster/2026', body: legacyPage("2026 Men's Soccer Roster", 3) }]);
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r.players).toHaveLength(3);
    expect(r).toMatchObject({ season: 2026, dated: true });
    // The same feed for the season it names is read as before.
    const g = new FakeFetcher([{ match: /\/api\/v2\/Rosters/, body: JSON.stringify(json) }]);
    const same = await sidearmAdapter.roster(g, { ...ctx, season: 2025 });
    expect(same).toMatchObject({ season: 2025, dated: true });
    expect(same.players).toHaveLength(30);
  });

  it('a dated address the site redirected to the undated page is not dated', async () => {
    const page = legacyPage('x', 12).replace(/<title>[\s\S]*?<\/title><meta[^>]*>/, '<title>Example Athletics</title>');
    const f: Fetcher = { get: async (url: string): Promise<HttpResponseLike> => {
      if (url.includes('/api/')) throw Object.assign(new Error('404'), { status: 404 });
      return { status: 200, url: 'https://gomason.com/sports/mens-soccer/roster', text: page, notModified: false };
    } };
    const r = await sidearmAdapter.roster(f, ctx);
    expect(r).toMatchObject({ dated: false, season: null });
    expect(isFullSeasonRead(r, 2026)).toBe(false);
  });

  it('a past season\'s dated address showing the current roster is skipped', async () => {
    const f = new FakeFetcher([NO_JSON, { match: 'https://gomason.com/sports/mens-soccer/roster/2024', body: legacyPage("2026 Men's Soccer Roster", 20) }]);
    const r = await sidearmAdapter.roster(f, { ...ctx, season: 2024 });
    expect(r).toMatchObject({ players: [], otherSeason: 2026 });
  });

  it('nothing at all is still "not found"', async () => {
    await expect(sidearmAdapter.roster(new FakeFetcher([{ match: /./, status: 404 }]), ctx)).rejects.toThrow(/not found/);
  });
});

describe('WMT roster(): the page in play naming last season is skipped', () => {
  const vctx: SiteContext = { host: 'virginiasports.com', baseUrl: 'https://virginiasports.com', gender: 'm', season: 2027, sportSlug: 'msoc', sportId: null, teamSlug: null };
  it('a 2026-27 page read for 2027 gives nothing, for 2026 the squad', async () => {
    vi.setSystemTime(new Date('2027-07-20T12:00:00Z'));
    try {
      const f = new FakeFetcher([{ match: 'https://virginiasports.com/sports/msoc/roster', file: 'wmt/virginia-msoc-roster.html' }]);
      const r = await wmtAdapter.roster(f, vctx);
      expect(r).toMatchObject({ players: [], otherSeason: 2026 });
    } finally { vi.setSystemTime(new Date('2026-07-20T12:00:00Z')); }
    const g = new FakeFetcher([{ match: 'https://virginiasports.com/sports/msoc/roster', file: 'wmt/virginia-msoc-roster.html' }]);
    const now = await wmtAdapter.roster(g, { ...vctx, season: 2026 });
    expect(now.players).toHaveLength(28);
    expect(isFullSeasonRead(now, 2026)).toBe(true);
  });
});
