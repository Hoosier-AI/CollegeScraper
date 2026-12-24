import { describe, expect, it } from 'vitest';
import { coachBody, coachHead, proCoachBody, proCoachHead } from '../src/seo/extra.js';
import { coachSummary, type CoachGame } from '../src/seo/coaches.js';

const ctx = { baseUrl: 'https://stats.example', currentSeason: 2026 };
const program = { id: 'p1', name: 'Indiana', gender: 'm', seo: 'indiana', logo: null };
const season = (y: number, w: number, l: number, t: number, over = {}) => ({ season: y, title: 'Head Coach', is_head: true, program, division: 'd1', conference: 'Big Ten', record: { w, l, t, conf_w: 3, conf_l: 2, conf_t: 1 }, ...over });
const game = (over: Partial<CoachGame> = {}): CoachGame => ({ season: 2026, slug: 'g1', date: '2026-10-10', venue: 'home', opponent: 'Butler', gf: 2, ga: 0, ...over });
const coach = (seasons: any[], over = {}) => {
  const h = seasons.filter((s) => s.is_head && s.record), sum = (k: string) => h.reduce((x, s) => x + s.record[k], 0);
  return { coach: { id: 'x', name: 'H. Coach', headshot: null }, seasons, head_record: h.length ? { w: sum('w'), l: sum('l'), t: sum('t'), seasons: h.length, win_share: 0.5 } : null, extras: { games: [], places: [] }, ...over } as any;
};

describe('college coach pages', () => {
  it('go to search only with enough games as head coach', () => {
    const robots = (seasons: any[]) => coachHead(coach(seasons), 'x', ctx).robots;
    expect(robots([season(2026, 0, 0, 0, { is_head: false, title: 'Assistant Coach', record: { w: 12, l: 3, t: 2 } })])).toBe('noindex,follow');
    expect(robots([season(2026, 0, 0, 0, { record: null })])).toBe('noindex,follow');
    expect(robots([season(2026, 2, 2, 0)])).toBe('noindex,follow');
    expect(robots([season(2026, 2, 2, 1)])).toBeNull();
    expect(robots([season(2026, 0, 0, 0, { is_head: false }), season(2025, 9, 5, 3)])).toBeNull();
  });
  it('sum up the record, venues, goals, biggest win and best season', () => {
    const games = [game(), game({ venue: 'away', gf: 1, ga: 1 }), game({ venue: 'neutral', gf: 0, ga: 3 }), game({ gf: 6, ga: 1, opponent: 'Purdue', date: '2025-09-01', season: 2025 }), game({ venue: 'away', gf: 0, ga: 1, season: 2025 })];
    const text = coachSummary(coach([season(2026, 10, 5, 5), season(2025, 4, 10, 2)]), { games, places: [] }, 2026).join(' ');
    expect(text).toContain("head coach, Indiana men's soccer (NCAA Division I, Big Ten), 2026 season");
    expect(text).toContain('14-15-7 over 2 seasons (2025 to 2026), winning 38.9% of games');
    expect(text).toContain('In conference games: 6-4-2.');
    expect(text).toContain('2-0-0 at home, 0-1-1 away and 0-1-0 at neutral sites; 9 goals scored and 6 conceded (1.80 and 1.20 a game), with 1 shutout.');
    expect(text).toContain('Biggest win: 6-1 against Purdue on');
    expect(text).toContain('Best season by results: 2026, 10-5-5 with Indiana.');
  });
  it('say nothing the data does not hold', () => {
    const d = coach([season(2025, 0, 0, 0, { is_head: false, title: 'Assistant Coach', record: null })]);
    expect(coachSummary(d, { games: [], places: [] }, 2026)).toEqual(["H. Coach: Assistant Coach, Indiana men's soccer (NCAA Division I, Big Ten), last listed in 2025."]);
    expect(coachBody(d, 'x', ctx)).not.toMatch(/undefined|NaN|null|Latest results/);
    expect(coachHead(coach([season(2026, 5, 5, 5)]), 'x', ctx).description).toContain('over 1 season.');
  });
  it('list places, goals and the last ten results, escaped', () => {
    const games = Array.from({ length: 12 }, (_, i) => game({ slug: `g${i}`, opponent: i ? 'Butler' : 'A&M <b>' }));
    const html = coachBody(coach([season(2026, 12, 0, 0)], { extras: { games, places: [{ program_id: 'p1', season: 2026, rank: 2 }] } }), 'x', ctx);
    expect(html).toContain('<td>Big Ten, 2nd</td><td>24-0</td>');
    expect(html.match(/Won 2-0/g)).toHaveLength(10);
    expect(html).toContain('A&amp;M &lt;b&gt;');
    expect(html).toContain('href="/matches/g0"');
  });
});

describe('pro coach pages', () => {
  const job = (id: number, name: string, over = {}) => ({ team: { id, name, slug: null }, start: '2024-02-01', end: null, current: true, ...over });
  const cup = (n: number) => Array.from({ length: n }, (_, i) => ({ league: 'MLS Cup', country: 'USA', season: String(2020 + i) }));
  const one = { coach: { name: 'D. Smith', nationality: null }, career: [job(1, 'A'), job(1, 'A', { current: false })], trophies: [], runners_up: 0, results: [] } as any;
  it('go to search with three clubs and trophies between them', () => {
    const robots = (o: object) => proCoachHead({ ...one, ...o }, 14, ctx).robots;
    expect(robots({})).toBe('noindex,follow');
    expect(robots({ career: [job(1, 'A'), job(2, 'B')] })).toBe('noindex,follow');
    expect(robots({ career: [job(1, 'A'), job(2, 'B')], trophies: cup(1) })).toBeNull();
    expect(robots({ trophies: cup(2) })).toBeNull();
    expect(robots({ career: [job(1, 'A'), job(2, 'B'), job(3, 'C')] })).toBeNull();
  });
  it('sum up spells and trophies and claim no win-loss record', () => {
    const html = proCoachBody({ ...one, trophies: cup(2), runners_up: 1 }, 14);
    expect(html).toContain('D. Smith is listed as coach of A since 2024. We list 2 coaching spells at 1 team, the first dated one starting in 2024. 2 trophies as coach: MLS Cup (2). Runner-up finishes: 1.');
    expect(html).not.toMatch(/undefined|NaN|record|Latest/);
  });
});
