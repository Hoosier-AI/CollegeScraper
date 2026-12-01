import { describe, expect, it } from 'vitest';
import { cupKnockout, type CupFixture } from '../../src/pro/bracket.js';
import { proPlayoffCalendar } from '../../src/pro/playoffCalendar.js';
import { simulatePlayoffs, seeded } from '../../src/pro/playoffSim.js';
import { playoffGames } from '../../src/pro/playoffs.js';
import { PLAYOFF_FORMATS, oddsLabels } from '../../src/pro/playoffFormats.js';

// A small MLS-shaped playoff: two conferences of four, Round One best of three, then conference finals and the cup.
const MLS = { ...PLAYOFF_FORMATS.mls, labels: { 8: 'Round One', 4: 'Conference Finals', 2: 'MLS Cup' }, bestOf: { 8: 3 }, bracketSize: 8 };
let seq = 0;
const ids = new Map<string, number>();
const tid = (n: string) => { if (!ids.has(n)) ids.set(n, ids.size + 1); return ids.get(n)!; };
function fx(round: string, at: string, home: string, hs: number | null, as: number | null, away: string, o: Partial<CupFixture> = {}): CupFixture {
  const played = hs != null && as != null;
  return { id: ++seq, slug: `${at}-${home}-${away}`.toLowerCase(), kickoff: `${at}T23:00:00+00:00`, status: played ? 'final' : 'scheduled', status_short: played ? 'FT' : 'NS', round,
    home: { id: tid(home), name: home, logo: null, score: hs, slug: home.toLowerCase() }, away: { id: tid(away), name: away, logo: null, score: as, slug: away.toLowerCase() },
    et: [null, null], pen: [null, null], winner: !played ? null : hs! > as! ? 'home' : as! > hs! ? 'away' : 'draw', ...o };
}
const seeds = () => new Map<number, { seed: number; group: string }>([
  ['E1', 1, 'East'], ['E2', 2, 'East'], ['E3', 3, 'East'], ['E4', 4, 'East'], ['W1', 1, 'West'], ['W2', 2, 'West'], ['W3', 3, 'West'], ['W4', 4, 'West'],
].map(([n, s, g]) => [tid(n as string), { seed: s as number, group: g as string }]));
const R1 = 'Quarter-finals';
const roundOne = () => [
  fx(R1, '2026-11-21', 'E1', 2, 0, 'E4'), fx(R1, '2026-11-21', 'E2', 0, 1, 'E3'), fx(R1, '2026-11-22', 'W1', 1, 0, 'W4'), fx(R1, '2026-11-22', 'W2', 1, 1, 'W3', { status_short: 'PEN', pen: [4, 2], winner: 'home' }),
  fx(R1, '2026-11-28', 'E4', 0, 1, 'E1'), fx(R1, '2026-11-28', 'E3', 0, 2, 'E2'), fx(R1, '2026-11-29', 'W4', 2, 0, 'W1'), fx(R1, '2026-11-29', 'W3', 0, 1, 'W2'),
  fx(R1, '2026-12-02', 'E2', null, null, 'E3'), fx(R1, '2026-12-02', 'W1', null, null, 'W4'),
];
const opts = () => ({ labels: MLS.labels, bestOf: MLS.bestOf, seeds: seeds() });
const at = (day: string) => Date.parse(`${day}T17:00:00Z`);

describe('playoff calendar', () => {
  it('is on (promoted) during Round One, with the next game day', () => {
    const fixtures = roundOne();
    const c = proPlayoffCalendar({ format: MLS, season: 2026, current: true, fixtures, knockout: cupKnockout(fixtures, (s) => s, opts()), now: at('2026-12-01') });
    expect(c.phase).toBe('round_one'); expect(c.promote).toBe(true);
    expect(c.rounds.map((r) => [r.label, r.ties_done, r.ties, r.state])).toEqual([['Round One', 2, 4, 'on'], ['Conference Finals', 0, 2, 'upcoming'], ['MLS Cup', 0, 1, 'upcoming']]);
    expect(c.next).toEqual({ round: 'Round One', on: '2026-12-02', games: 2 });
    expect(c.window).toEqual({ starts_on: '2026-11-18', ends_on: '2026-12-20' });
  });
  it('is not promoted before the field is known, or for a past season', () => {
    const none = proPlayoffCalendar({ format: MLS, season: 2026, current: true, fixtures: [], knockout: cupKnockout([], (s) => s), now: at('2026-10-01') });
    expect(none.phase).toBe('regular'); expect(none.promote).toBe(false); expect(none.source).toBe('typical');
    const fixtures = roundOne();
    const past = proPlayoffCalendar({ format: MLS, season: 2026, current: false, fixtures, knockout: cupKnockout(fixtures, (s) => s, opts()), now: at('2026-12-01') });
    expect(past.promote).toBe(false);
  });
  it('keeps the champion on show for two days after the final, then is done', () => {
    const fixtures = [...roundOne().slice(0, 8), fx(R1, '2026-12-02', 'E2', 1, 0, 'E3'), fx(R1, '2026-12-02', 'W1', 3, 0, 'W4'),
      fx('Semi-finals', '2026-12-06', 'E1', 1, 0, 'E2'), fx('Semi-finals', '2026-12-06', 'W1', 2, 1, 'W2'), fx('Final', '2026-12-12', 'E1', 2, 1, 'W1')];
    const k = cupKnockout(fixtures, (s) => s, opts());
    const on = proPlayoffCalendar({ format: MLS, season: 2026, current: true, fixtures, knockout: k, now: at('2026-12-13') });
    expect(on.champion?.name).toBe('E1'); expect(on.champion?.slug).toBe('e1'); expect(on.phase).toBe('mls_cup'); expect(on.promote).toBe(true);
    const after = proPlayoffCalendar({ format: MLS, season: 2026, current: true, fixtures, knockout: k, now: at('2026-12-15') });
    expect(after.phase).toBe('done'); expect(after.promote).toBe(false);
  });
});

describe('playoff games', () => {
  it('numbers series games, carries the series score and marks who went through', () => {
    const g = playoffGames(MLS, roundOne(), seeds());
    const e1 = g.filter((x) => x.home.name === 'E1' || x.away.name === 'E1');
    expect(e1.map((x) => [x.game_no, x.series_before, x.advanced])).toEqual([[1, [0, 0], null], [2, [0, 1], tid('E1')]]);
    const e2 = g.filter((x) => x.home.name === 'E2' || x.away.name === 'E2');
    expect(e2.map((x) => x.game_no)).toEqual([1, 2, 3]);
    expect(e2[2]!.series_before).toEqual([1, 1]);
    expect(g.find((x) => x.home.name === 'W2')!.winner).toBe('home'); // won the shootout
    expect(g[0]!.conference).toBe('East'); expect(g[0]!.home.seed).toBe(1);
  });
  it('drops a third game the source lists after a 2-0 sweep', () => {
    const rows = [...roundOne(), fx(R1, '2026-12-03', 'E1', null, null, 'E4')];
    expect(playoffGames(MLS, rows, seeds()).filter((x) => x.home.name === 'E1' || x.away.name === 'E1')).toHaveLength(2);
  });
});

describe('playoff simulation', () => {
  const ratings = (o: Record<string, number> = {}) => new Map([...ids.entries()].map(([n, id]) => [String(id), o[n] ?? 1500]));
  it('chances add up: two finalists, one champion; the knocked-out have none', () => {
    const fixtures = roundOne();
    const b = cupKnockout(fixtures, (s) => s, opts()).bracket!;
    const r = simulatePlayoffs(b, ratings(), { bestOf: [3, null, null], sims: 4000, rng: seeded(7), model: [0.25, 0.25, 0.24, 0.22, 0.2, 0.17, 0.14, 0.11, 0.08, 0.05] });
    const sum = (i: number) => [...r.reach.values()].reduce((s, v) => s + v[i]!, 0);
    expect(sum(0)).toBeCloseTo(4, 6); expect(sum(1)).toBeCloseTo(2, 6); expect(sum(2)).toBeCloseTo(1, 6);
    expect(r.reach.get(String(tid('E1')))![0]).toBe(1); // through already
    expect(r.reach.get(String(tid('E4')))).toEqual([0, 0, 0]); expect(r.alive.get(String(tid('E4')))).toBe(false);
    expect(r.alive.get(String(tid('E3')))).toBe(true);
  });
  it('a much stronger team is the favourite, and a seeded run repeats exactly', () => {
    const b = cupKnockout(roundOne(), (s) => s, opts()).bracket!;
    const run = () => simulatePlayoffs(b, ratings({ E1: 1900 }), { bestOf: [3, null, null], sims: 3000, rng: seeded(1), model: [0.25, 0.25, 0.24, 0.22, 0.2, 0.17, 0.14, 0.11, 0.08, 0.05] });
    const a = run(), c = run();
    expect(a.reach.get(String(tid('E1')))).toEqual(c.reach.get(String(tid('E1'))));
    const champ = [...a.reach.entries()].sort((x, y) => y[1][2]! - x[1][2]!)[0]![0];
    expect(champ).toBe(String(tid('E1')));
  });
  it('odds labels follow the format', () => {
    expect(oddsLabels(PLAYOFF_FORMATS.mls)).toEqual(['Conference Semifinals', 'Conference Finals', 'MLS Cup', 'Champion']);
    expect(oddsLabels(PLAYOFF_FORMATS.nwsl)).toEqual(['Semifinals', 'NWSL Championship', 'Champion']);
  });
});
