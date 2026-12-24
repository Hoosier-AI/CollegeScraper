// Pure head/body/template rendering for the server-rendered public pages.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { conferenceHead, isThinPlayer, matchHead, notFoundHead, playerHead, renderHead, teamHead } from '../src/seo/head.js';
import { matchBody, playerBody, playerSummary, teamBody, ctaHref } from '../src/seo/body.js';
import { injectPage, plainShell } from '../src/seo/template.js';
import { classLabel, clip, parseSeason } from '../src/seo/util.js';
import { conferenceFixture, CURRENT, matchFixture, playerFixture, teamFixture } from './helpers/seoFixtures.js';

const ctx = { baseUrl: 'https://plaibook-college-scraper.onrender.com/', currentSeason: CURRENT };
const ldOf = (h: { jsonLd: Record<string, unknown>[] }, type: string) => h.jsonLd.find((j) => j['@type'] === type) as any;

describe('teamHead', () => {
  it('builds title, description and an absolute canonical without the current season', () => {
    const h = teamHead(teamFixture(), ctx);
    expect(h.title).toBe("Duke Men's Soccer 2026: Roster, Schedule and Stats | Plaibook Live");
    expect(h.canonical).toBe('https://plaibook-college-scraper.onrender.com/teams/duke/men');
    expect(h.description).toContain('8-2-1 overall (3-1-0 ACC)');
    expect(h.description).toContain('head coach Kevin Coach');
    expect(h.description.length).toBeLessThanOrEqual(160);
    expect(h.robots).toBeNull();
  });
  it('keeps season in the canonical only when it is not the current one', () => {
    expect(teamHead(teamFixture({ season: 2025 }), ctx).canonical).toBe('https://plaibook-college-scraper.onrender.com/teams/duke/men?season=2025');
  });
  it('emits SportsTeam with sport, conference and coach, plus breadcrumbs', () => {
    const h = teamHead(teamFixture(), ctx);
    const team = ldOf(h, 'SportsTeam');
    expect(team.sport).toBe('Soccer');
    expect(team.gender).toBe('Male');
    expect(team.memberOf).toMatchObject({ '@type': 'SportsOrganization', name: 'Atlantic Coast Conference', url: 'https://plaibook-college-scraper.onrender.com/conferences/acc' });
    expect(team.coach).toEqual({ '@type': 'Person', name: 'Kevin Coach' });
    expect(team.athlete[0]).toMatchObject({ '@type': 'Person', url: 'https://plaibook-college-scraper.onrender.com/players/jane-doe-222222' });
    const bc = ldOf(h, 'BreadcrumbList');
    expect(bc.itemListElement.map((i: any) => i.name)).toEqual(['Plaibook Live', 'Teams', "Duke Men's Soccer"]);
  });
  it('gives a program with no current season the plain address it is listed under (Houston Baptist)', () => {
    const old = teamFixture({ season: 2024, default_season: 2024 });
    expect(teamHead(old, ctx).canonical).toBe('https://plaibook-college-scraper.onrender.com/teams/duke/men');
    expect(teamHead(teamFixture({ season: 2023, default_season: 2024 }), ctx).canonical).toBe('https://plaibook-college-scraper.onrender.com/teams/duke/men?season=2023');
  });
  it('noindexes programs that are not NCAA members that season', () => {
    expect(teamHead(teamFixture({ member: false }), ctx).robots).toBe('noindex,follow');
  });
});

describe('playerHead', () => {
  it('emits Person with the team affiliation', () => {
    const h = playerHead(playerFixture(), ctx);
    expect(h.title).toBe("Jane Doe - Duke Men's Soccer Stats | Plaibook Live");
    expect(h.canonical).toBe('https://plaibook-college-scraper.onrender.com/players/jane-doe-222222');
    expect(h.description).toContain('2026: 6 goals, 3 assists in 11 games');
    const p = ldOf(h, 'Person');
    expect(p.affiliation).toMatchObject({ '@type': 'SportsTeam', sport: 'Soccer', url: 'https://plaibook-college-scraper.onrender.com/teams/duke/men' });
    expect(h.robots).toBeNull();
  });
  it('noindexes players without appearances and players who asked', () => {
    const none = playerFixture();
    none.seasons = none.seasons.map((s) => ({ ...s, gp: 0 }));
    expect(playerHead(none, ctx).robots).toBe('noindex,follow');
    expect(playerHead(playerFixture({ noindex: true }), ctx).robots).toBe('noindex,follow');
  });
  it('noindexes 1-2 games with no goal or assist, and indexes again at 3 games or a goal or assist', () => {
    const base = playerFixture();
    const one = (over: Record<string, number>) => ({ ...base, seasons: [{ ...base.seasons[0]!, gp: 2, goals: 0, assists: 0, ...over }] });
    expect(isThinPlayer(one({}))).toBe(true);
    expect(playerHead(one({}), ctx).robots).toBe('noindex,follow');
    expect(playerHead(one({ gp: 3 }), ctx).robots).toBeNull();
    expect(playerHead(one({ goals: 1 }), ctx).robots).toBeNull();
    expect(playerHead(one({ assists: 1 }), ctx).robots).toBeNull();
    // Career, not one season: two seasons of 2 games is 4.
    expect(playerHead({ ...base, seasons: [one({}).seasons[0]!, { ...one({}).seasons[0]!, season: 2025 }] }, ctx).robots).toBeNull();
  });
});

describe('matchHead', () => {
  it('describes a final with SportsEvent competitors, start and location', () => {
    const h = matchHead(matchFixture(), ctx);
    expect(h.title).toBe("Wake Forest 1-2 Duke, Sep 12, 2026: Men's Soccer Box Score | Plaibook Live");
    expect(h.description).toContain('Goals: Jane Doe 12′');
    const e = ldOf(h, 'SportsEvent');
    expect(e.sport).toBe('Soccer');
    expect(e.startDate).toBe(new Date(1789254000 * 1000).toISOString().replace('.000Z', 'Z'));
    expect(e.competitor).toHaveLength(2);
    expect(e.homeTeam.name).toBe("Duke Men's Soccer");
    expect(e.location).toEqual({ '@type': 'Place', name: 'Koskinen Stadium', address: 'Durham, N.C.' });
    expect(e.description).toBe('Final: Wake Forest 1, Duke 2');
  });
  it('uses the date alone when kickoff is not published, and a preview title before the match', () => {
    const h = matchHead(matchFixture({ status: 'scheduled', kickoff_tbd: true, home: { ...matchFixture().home, score: null }, away: { ...matchFixture().away, score: null } }), ctx);
    expect(ldOf(h, 'SportsEvent').startDate).toBe('2026-09-12');
    expect(h.title).toContain('Wake Forest at Duke, Sep 12, 2026');
    expect(h.title).toContain('Preview');
  });
});

describe('renderHead and body', () => {
  it('escapes text and keeps JSON-LD inert', () => {
    const t = teamFixture({ name: 'A&M "Aggies" </script>' });
    const html = renderHead(teamHead(t, ctx));
    expect(html).toContain('<title>A&amp;M &quot;Aggies&quot; &lt;/script&gt;');
    expect(html).not.toMatch(/<\/script>.*<\/script>.*Aggies/);
    const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) ?? [];
    expect(ld.length).toBe(2);
    for (const block of ld) expect(block.slice(35, -9)).not.toContain('</');
  });
  it('team body: facts, roster links, results and the Tekki link', () => {
    const b = teamBody(teamFixture(), ctx);
    expect(b.startsWith('<section id="ssr">')).toBe(true);
    expect(b).toContain('<h1>Duke Men&#39;s Soccer 2026</h1>');
    expect(b).toContain('<a href="/players/jane-doe-222222">Jane &lt;Doe&gt;</a>');
    expect(b).toContain('<a href="/matches/2026-09-12-wake-forest-at-duke-men">W 2-1</a>');
    expect(b).toContain('<a href="/conferences/acc">Atlantic Coast Conference</a>');
    expect(b).toContain('<a href="/teams/duke/men?season=2025">2025</a>');
    expect(b).toContain(`href="${ctaHref('team').replace(/&/g, '&amp;')}"`);
    expect(ctaHref('team')).toBe('https://www.plaibook.soccer/?utm_source=stats&utm_medium=referral&utm_campaign=team');
    expect(b).not.toMatch(/football/i);
  });
  it('player and match bodies link back to teams and players', () => {
    expect(playerBody(playerFixture())).toContain('<a href="/teams/duke/men">Duke Men&#39;s Soccer</a>');
    const m = matchBody(matchFixture(), ctx);
    expect(m).toContain('<h1>Wake Forest 1, Duke 2</h1>');
    expect(m).toContain('12′ Goal (Duke): Jane Doe');
    expect(m).toContain('<a href="/players/jane-doe-222222">Jane Doe</a>');
  });
  it('conference head names the leaders', () => {
    const h = conferenceHead(conferenceFixture(), ctx);
    expect(h.canonical).toBe('https://plaibook-college-scraper.onrender.com/conferences/acc');
    expect(h.description).toContain("Wake Forest lead the men's table");
  });
  it('not-found head has no canonical and is noindex', () => {
    const h = notFoundHead(ctx);
    expect(h.canonical).toBeNull();
    expect(h.robots).toBe('noindex');
  });
});

describe('template', () => {
  const shell = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  it('ui/index.html carries both markers and an absolute og:image', () => {
    expect(shell).toContain('<!--ssr-head-->');
    expect(shell).toContain('<!--ssr-body-->');
    expect(shell).toContain('<meta property="og:image" content="https://www.plaibook.live/brand/og.png" />');
  });
  it('replaces the generic tags so each appears once, and puts #ssr after #root', () => {
    const html = injectPage(shell, renderHead(teamHead(teamFixture(), ctx)), teamBody(teamFixture(), ctx));
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html.match(/name="description"/g)).toHaveLength(1);
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(html.match(/property="og:image"/g)).toHaveLength(1);
    expect(html).toContain('<meta property="og:site_name" content="Plaibook Live" />');
    expect(html.indexOf('<div id="root"></div>')).toBeLessThan(html.indexOf('<section id="ssr">'));
    expect(plainShell(shell)).not.toContain('<!--ssr-');
  });
});

describe('util', () => {
  it('parses seasons strictly, clips at a word boundary, labels classes', () => {
    expect(parseSeason('2025')).toBe(2025);
    expect(parseSeason('20x5')).toBeNull();
    expect(parseSeason(undefined)).toBeNull();
    expect(clip('word '.repeat(60), 40).length).toBeLessThanOrEqual(40);
    expect(classLabel(null, 3, true)).toBe('R-Jr.');
    expect(classLabel('Gr.', null)).toBe('Gr.');
  });
});

describe('search quality', () => {
  it('title-cases names that arrive all caps, and leaves real spellings alone', async () => {
    const { displayName } = await import('../src/seo/util.js');
    expect(displayName('MALIK ALI')).toBe('Malik Ali');
    expect(displayName("O'CONNOR-MCDONALD")).toBe("O'Connor-McDonald");
    expect(displayName('JOHN SMITH III')).toBe('John Smith III');
    expect(displayName('DeAndre van Dijk')).toBe('DeAndre van Dijk');
    expect(displayName('  ')).toBe('');
  });
  it('keeps score-only finals out of search, but not games with a box score', () => {
    const thin = matchFixture();
    thin.events = [];
    thin.players = { home: [], away: [] };
    thin.team_stats = { home: null, away: null };
    expect(matchHead(thin, ctx).robots).toBe('noindex,follow');
    expect(matchHead(matchFixture(), ctx).robots).toBeNull();
  });
});

describe('unplayed games', () => {
  it('keeps scheduled, postponed and cancelled games out of search, but not live or final ones', () => {
    for (const status of ['scheduled', 'postponed', 'cancelled']) {
      const m = matchFixture();
      m.status = status;
      m.home.score = null;
      m.away.score = null;
      expect(matchHead(m, ctx).robots).toBe('noindex,follow');
    }
    const live = matchFixture();
    live.status = 'live';
    expect(matchHead(live, ctx).robots).toBeNull();
    expect(matchHead(matchFixture(), ctx).robots).toBeNull();
  });
});

describe('player page summary and recent matches', () => {
  const s26 = playerFixture().seasons[0]!;
  const s25 = { ...s26, season: 2025, gp: 9, gs: 2, minutes: 400, goals: 1, assists: 1 };
  it('adds rates and career totals the season table does not show', () => {
    expect(playerSummary(playerFixture({ seasons: [s26, s25] }))).toEqual([
      'Career: 20 games over 2 seasons for Duke, with 7 goals and 4 assists.',
      'In 2026: started 10 of 11 games, averaged 75 minutes a game, had a goal or assist every 91 minutes, put 47% of 30 shots on goal.',
      '420 minutes more than the season before (1 goal and 1 assist in 2025).',
    ]);
  });
  it('says nothing for a player who never appeared, and no scoring rates for a goalkeeper', () => {
    expect(playerSummary(playerFixture({ seasons: [{ ...s26, gp: 0 }] }))).toEqual([]);
    expect(playerSummary(playerFixture({ seasons: [{ ...s26, saves: 40 }] })).join(' ')).not.toMatch(/goal or assist|shots/);
  });
  it('lists recent matches with links, escaped', () => {
    const html = playerBody(playerFixture({ recent: [{ slug: '2026-09-12-wake-forest-at-duke-men', date: '2026-09-12', home: 'Duke', away: 'A&M', home_score: 2, away_score: 1, minutes: 80, goals: 1, assists: 0, saves: null }] }));
    expect(html).toContain('<a href="/matches/2026-09-12-wake-forest-at-duke-men">A&amp;M 1, Duke 2</a>; 80 minutes, 1 goal');
  });
});
