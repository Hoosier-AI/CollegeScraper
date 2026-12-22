// /leaders server render follows the query (2026-12-21), and the latest poll shows each team's current record.
import { describe, it, expect } from 'vitest';
import { DEFAULT_LEADERS, leadersBody, leadersHead, leadersQuery, leadersQueryString } from '../src/seo/extra.js';
import { latestPollRecord, recordGames } from '../src/college/pollRecord.js';

const ctx = { baseUrl: 'https://www.plaibook.live', currentSeason: 2026 };
const keeper = { player_id: 'p1', display_name: 'Ava de Leest', program_name: 'Boise St.', school_seo: 'boise-st', gender: 'w', gp: 20, gk_minutes: 1777, gaa: 0.3, goals: 0 };

describe('leadersQuery', () => {
  it('reads stat, division, gender and kind, and drops anything unknown', () => {
    expect(leadersQuery({ stat: 'gaa', division: 'd1' })).toEqual({ kind: 'player', stat: 'gaa', division: 'd1', gender: null });
    expect(leadersQuery({ stat: 'gaa', division: 'd1', gender: 'w' })).toEqual({ kind: 'player', stat: 'gaa', division: 'd1', gender: 'w' });
    expect(leadersQuery({ stat: 'bogus', division: 'd9', gender: 'x' })).toEqual(DEFAULT_LEADERS);
    expect(leadersQuery({ stat: ['gaa', 'goals'] })).toEqual(DEFAULT_LEADERS);
    expect(leadersQuery(undefined)).toEqual(DEFAULT_LEADERS);
    expect(leadersQuery({ kind: 'team', stat: 'ga_pg' }).stat).toBe('ga_pg');
    expect(leadersQuery({ kind: 'team', stat: 'gaa' }).stat).toBeNull();
    expect(leadersQuery({ per90: '1' }).stat).toBe('goals_p90');
    expect(leadersQuery({ per90: '1', stat: 'saves' }).stat).toBe('saves_p90');
  });
  it('has one canonical form', () => {
    expect(leadersQueryString(leadersQuery({ gender: 'w', division: 'd1', stat: 'gaa' }))).toBe('stat=gaa&division=d1&gender=w');
    expect(leadersQueryString(DEFAULT_LEADERS)).toBe('');
    expect(leadersQueryString(leadersQuery({ stat: 'gaa' }), 2025, 2026)).toBe('stat=gaa&season=2025');
  });
});

describe('leaders head and body', () => {
  it('names the requested list', () => {
    const query = leadersQuery({ stat: 'gaa', division: 'd1', gender: 'w' });
    const d = { season: 2026, query, lists: [{ gender: 'w' as const, stat: 'gaa', rows: [keeper], min_sample: '450+ minutes in goal' }], slugs: new Map([['p1', 'ava-de-leest-1']]) };
    const h = leadersHead(d, ctx);
    expect(h.title).toBe("Women's Division I College Soccer Goals Against Average Leaders 2026 | Plaibook Live");
    expect(h.canonical).toBe('https://www.plaibook.live/leaders?stat=gaa&division=d1&gender=w');
    expect(h.description).toContain('Ava de Leest of Boise St. leads with 0.30');
    const b = leadersBody(d, ctx);
    expect(b).toContain("<h1>Women&#39;s Division I Goals Against Average Leaders 2026</h1>");
    expect(b).toContain('<td>0.30</td>');
    expect(b).toContain('Minutes in goal');
    expect(b).toContain('Players with 450+ minutes in goal.');
  });
  it('keeps the default page as it was', () => {
    const d = { season: 2026, query: DEFAULT_LEADERS, lists: [{ gender: 'm' as const, stat: 'goals', rows: [{ ...keeper, display_name: 'Seth Davidson', program_name: 'Wis.-Superior', gender: 'm', goals: 30 }], min_sample: null }], slugs: new Map() };
    const h = leadersHead(d, ctx);
    expect(h.title).toBe('College Soccer Stat Leaders 2026: Goals, Assists, Points | Plaibook Live');
    expect(h.canonical).toBe('https://www.plaibook.live/leaders');
    expect(leadersBody(d, ctx)).toContain('<h1>College Soccer Leaders 2026</h1>');
  });
});

describe('latestPollRecord', () => {
  it('shows the current record when USC printed a stale one', () => {
    expect(latestPollRecord('14-4-6', { w: 15, l: 4, t: 6 })).toBe('15-4-6');
    expect(latestPollRecord('13-3-7', { w: 13, l: 4, t: 7 })).toBe('13-4-7');
  });
  it("keeps USC's record where ours is missing a game, or there is none", () => {
    expect(latestPollRecord('17-3-2', { w: 16, l: 3, t: 2 })).toBe('17-3-2');
    expect(latestPollRecord('17-3-2', null)).toBe('17-3-2');
    expect(latestPollRecord(null, { w: 9, l: 1, t: 0 })).toBeNull();
  });
  it('counts games in a printed record', () => {
    expect(recordGames('14-4-6')).toBe(24);
    expect(recordGames('17-3')).toBe(20);
    expect(recordGames('RV')).toBeNull();
  });
});
