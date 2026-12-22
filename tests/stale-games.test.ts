// close-stale-games (2026-12-21): past games still "scheduled" with no result are settled from evidence or auto-closed.
import { describe, it, expect } from 'vitest';
import { ncaaVerdict, siteVerdict, dbVerdict, sameResultElsewhere, autoCloseReason } from '../src/jobs/staleGames.js';
import { parseGqlScoreboard } from '../src/sources/ncaa/scoreboardGql.js';

const entry = (o: Record<string, unknown>) => ({ date: '2026-09-26', startTimeLocal: null, opponentName: 'Wellesley', opponentSiteId: null, homeAway: 'H', location: null, isConference: false, isExhibition: false, tournament: null, state: 'scheduled', result: null, boxScoreUrl: null, siteGameId: null, attendance: null, oppId: 'well', ...o }) as any;
const g = { id: 'g1', game_date: '2026-09-26', home_program_id: 'mit', away_program_id: 'well' } as any;

describe('ncaaVerdict', () => {
  const sb = (state: string, raw: string | null, h: number | null = null, a: number | null = null) => ({ state, gameStateRaw: raw, home: { score: h }, away: { score: a } });
  it('a final or a score is a result', () => {
    expect(ncaaVerdict(sb('final', 'F', 2, 1))).toBe('played');
    expect(ncaaVerdict(sb('scheduled', 'P', 1, 1))).toBe('played');
  });
  it('postponed ("O") and cancelled are called off; upcoming or missing says nothing', () => {
    expect(ncaaVerdict(sb('postponed', 'O'))).toBe('off');
    expect(ncaaVerdict(sb('cancelled', 'C'))).toBe('off');
    expect(ncaaVerdict(sb('scheduled', 'P'))).toBeNull();
    expect(ncaaVerdict(undefined)).toBeNull();
  });
});

describe('parseGqlScoreboard', () => {
  it('reads NCAA.com\'s "O" as postponed', () => {
    const doc = { data: { contests: [{ contestId: 1, gameState: 'O', startDate: '09/26/2026', teams: [{ isHome: true, seoname: 'mit' }, { isHome: false, seoname: 'wellesley' }] }] } };
    expect(parseGqlScoreboard(doc, 'w' as any, 'd3' as any)[0]!.state).toBe('postponed');
  });
});

describe('siteVerdict', () => {
  it('a result against the same opponent within a day is played', () => {
    expect(siteVerdict(g, [entry({ date: '2026-09-27', state: 'final', result: { status: 'W', teamScore: 2, opponentScore: 0 } })], 'well', null)?.outcome).toBe('played_site');
  });
  it('the same opponent on another day is a moved game, also when the old day says postponed', () => {
    expect(siteVerdict(g, [entry({ date: '2026-09-30' })], 'well', null)?.outcome).toBe('moved');
    expect(siteVerdict(g, [entry({ state: 'postponed' }), entry({ date: '2026-10-07' })], 'well', null)?.outcome).toBe('moved');
  });
  it('cancelled or postponed with no make-up is called off', () => {
    expect(siteVerdict(g, [entry({ state: 'cancelled' })], 'well', null)?.outcome).toBe('off');
    expect(siteVerdict(g, [entry({ state: 'postponed' })], 'well', null)?.outcome).toBe('off');
  });
  it('another opponent\'s result that day means the stored opponent was wrong', () => {
    expect(siteVerdict(g, [entry({ oppId: 'unw', opponentName: 'University of Northwestern (MN)', state: 'final', result: { status: 'L', teamScore: 0, opponentScore: 1 } })], 'well', null)?.outcome).toBe('replaced');
  });
  it('still listed with no result, or gone without a word, says nothing', () => {
    expect(siteVerdict(g, [entry({})], 'well', null)).toBeNull();
    expect(siteVerdict(g, [], 'well', null)).toBeNull();
  });
});

describe('dbVerdict', () => {
  const f = (o: Record<string, unknown>) => ({ id: 'f', game_date: '2026-09-30', home_program_id: 'well', away_program_id: 'mit', ncaa_contest_id: null, ...o });
  it('the same pair played within 30 days: moved', () => {
    expect(dbVerdict(g, [f({})])).toBe('moved');
    expect(dbVerdict(g, [f({ game_date: '2026-11-20' })])).toBeNull();
  });
  it('both teams have an NCAA.com-listed final that day against others: replaced', () => {
    expect(dbVerdict(g, [f({ game_date: '2026-09-26', home_program_id: 'mit', away_program_id: 'x', ncaa_contest_id: 5 }), f({ id: 'f2', game_date: '2026-09-26', home_program_id: 'y', away_program_id: 'well', ncaa_contest_id: 6 })])).toBe('replaced');
    expect(dbVerdict(g, [f({ game_date: '2026-09-26', home_program_id: 'mit', away_program_id: 'x', ncaa_contest_id: 5 })])).toBeNull();
  });
});

describe('sameResultElsewhere', () => {
  it('finds the real game when the result is already stored against another team', () => {
    const e = entry({ state: 'final', result: { status: 'W', teamScore: 3, opponentScore: 1 } });
    const real = { id: 'r', game_date: '2026-09-26', status: 'final', home_program_id: 'mit', away_program_id: 'unw', home_score: 3, away_score: 1 } as any;
    expect(sameResultElsewhere(g, 'mit', e, [real])).toBe(true);
    expect(sameResultElsewhere(g, 'mit', e, [{ ...real, home_score: 2 }])).toBe(false);
  });
});

it('auto-close reason names the day', () => {
  expect(autoCloseReason('2026-12-21')).toBe('no result found, auto-closed 2026-12-21');
});

it('a scheduled copy beside the final of the same pair within a day is a duplicate', async () => {
  const { isTwinOfFinal } = await import('../src/jobs/staleGames.js');
  const g = { id: 'g', game_date: '2026-10-03', home_program_id: 'uic', away_program_id: 'wmu' };
  expect(isTwinOfFinal(g, [{ id: 'f', game_date: '2026-10-03', home_program_id: 'wmu', away_program_id: 'uic', ncaa_contest_id: 1 }])).toBe(true);
  expect(isTwinOfFinal(g, [{ id: 'f', game_date: '2026-10-06', home_program_id: 'wmu', away_program_id: 'uic', ncaa_contest_id: 1 }])).toBe(false);
});

it('an entry the school lists as an exhibition is not a result', () => {
  const g = { id: 'g1', game_date: '2026-08-27', home_program_id: 'uwo', away_program_id: 'aur' } as any;
  const e = { date: '2026-08-27', opponentName: 'Aurora University (Ill.)', homeAway: 'H', isExhibition: true, state: 'final', result: { status: 'W', teamScore: 2, opponentScore: 0 }, oppId: 'aur' } as any;
  expect(siteVerdict(g, [e], 'aur', null)?.outcome).toBe('exhibition');
});

it('"Florida College" is not Florida Southern College; "Maritime College" still finds SUNY Maritime College', async () => {
  const { buildAliasIndex, resolveName, prefixRun } = await import('../src/normalize/aliasIndex.js');
  const programs = [
    { id: 'fsc', gender: 'w', school_seo: 'fla-southern', name: 'Fla. Southern', short_name: 'Fla. Southern', name6: 'FLSOU' },
    { id: 'mar', gender: 'w', school_seo: 'suny-maritime', name: 'SUNY Maritime', short_name: 'SUNY Maritime', name6: 'SUNYM' },
  ];
  const schools = new Map([
    ['fla-southern', { seo: 'fla-southern', name: 'Fla. Southern', long_name: 'Florida Southern College' }],
    ['suny-maritime', { seo: 'suny-maritime', name: 'SUNY Maritime', long_name: 'SUNY Maritime College' }],
  ]);
  const scope = { gender: 'w', ownDivision: 'd2', ownConference: null, divisionOf: new Map([['fsc', 'd2'], ['mar', 'd2']]), conferenceOf: new Map() };
  const idx = buildAliasIndex(programs as any, schools as any);
  expect(resolveName(idx, scope as any, 'Florida College')).toBeNull();
  expect(resolveName(idx, scope as any, 'Maritime College')).toBe('mar');
  expect(prefixRun(['florida', 'college'], ['florida', 'southern', 'college'])).toBe(false);
});
