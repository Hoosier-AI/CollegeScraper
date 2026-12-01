import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cupKnockout, roundRank, tieResult, tiesOf, type CupFixture } from '../../src/pro/bracket.js';

const link = (slug: string) => `/pro/matches/${slug}`;
// The latest 30 results of three competitions as plaibook.live's /api/pro/leagues/:slug returned them on 2026-11-27
// (trimmed to the columns the bracket reads).
const real = JSON.parse(readFileSync(new URL('../../fixtures/pro/cup-knockouts.json', import.meta.url), 'utf8')) as Record<string, CupFixture[]>;

let seq = 0;
const TEAMS = new Map<string, number>();
const tid = (name: string) => { if (!TEAMS.has(name)) TEAMS.set(name, TEAMS.size + 1); return TEAMS.get(name)!; };
/** One fixture: fx('Semi-finals', '2026-05-01', 'A', 2, 1, 'B'); scores left out for a game still to play. */
function fx(round: string, day: string, home: string, hs: number | null, as: number | null, away: string, o: Partial<CupFixture> = {}): CupFixture {
  const id = ++seq, played = hs != null && as != null;
  return {
    id, slug: `${day}-${home}-vs-${away}`.toLowerCase(), kickoff: `${day}T19:00:00+00:00`, status: played ? 'final' : 'scheduled', status_short: played ? 'FT' : 'NS', round,
    home: { id: tid(home), name: home, logo: null, score: hs }, away: { id: tid(away), name: away, logo: null, score: as },
    et: [null, null], pen: [null, null], winner: !played ? null : hs! > as! ? 'home' : as! > hs! ? 'away' : 'draw', ...o,
  };
}
const pens = (h: number, a: number): Partial<CupFixture> => ({ status_short: 'PEN', pen: [h, a], winner: h > a ? 'home' : 'away' });
const names = (g: { home: { name: string | null } | null; away: { name: string | null } | null } | null) => (g ? `${g.home?.name} v ${g.away?.name}` : null);
const winner = (g: { home: { name: string | null; winner: boolean } | null; away: { name: string | null; winner: boolean } | null } | null) => (g?.home?.winner ? g.home.name : g?.away?.winner ? g.away.name : null);

describe('roundRank', () => {
  it('reads the US playoffs as the source names them (MLS Cup, NWSL and USL, 2025 and 2026)', () => {
    // MLS: a two-game wild-card round for the last places, then a best-of-three round of 16.
    expect(roundRank('Round of 32')).toEqual({ stage: 'knockout', size: 32 });
    expect(roundRank('Round of 16')).toEqual({ stage: 'knockout', size: 16 });
    expect(roundRank('Quarter-finals')).toEqual({ stage: 'knockout', size: 8 });
    expect(roundRank('Semi-finals')).toEqual({ stage: 'knockout', size: 4 });
    expect(roundRank('Final')).toEqual({ stage: 'knockout', size: 2 });
    expect(roundRank('Regular Season - 34').stage).toBe('league');
    expect(roundRank('Group Stage').stage).toBe('group');
  });
  it('reads the round names on the live data', () => {
    expect(roundRank('Final')).toEqual({ stage: 'knockout', size: 2 });
    expect(roundRank('Finals')).toEqual({ stage: 'knockout', size: 2 });
    expect(roundRank('Semi-finals')).toEqual({ stage: 'knockout', size: 4 });
    expect(roundRank('Quarter-finals')).toEqual({ stage: 'knockout', size: 8 });
    expect(roundRank('Round of 16')).toEqual({ stage: 'knockout', size: 16 });
    expect(roundRank('Round of 32')).toEqual({ stage: 'knockout', size: 32 });
    expect(roundRank('Round of 64')).toEqual({ stage: 'knockout', size: 64 });
    expect(roundRank('Knockout Round Play-offs')).toEqual({ stage: 'qualifying', size: null });
    expect(roundRank('1st Round')).toEqual({ stage: 'qualifying', size: null });
    expect(roundRank('2nd Round')).toEqual({ stage: 'qualifying', size: null });
    expect(roundRank('Preliminary Round')).toEqual({ stage: 'qualifying', size: null });
    expect(roundRank('Third place')).toEqual({ stage: 'third', size: null });
    expect(roundRank('3rd Place Final')).toEqual({ stage: 'third', size: null });
    expect(roundRank('Group Stage - 3')).toEqual({ stage: 'group', size: null });
    expect(roundRank('Group Stage')).toEqual({ stage: 'group', size: null });
    expect(roundRank('Regular Season - 12')).toEqual({ stage: 'league', size: null });
    expect(roundRank('League Stage - 5')).toEqual({ stage: 'league', size: null });
  });
  it('is tolerant of case, hyphens and plurals', () => {
    expect(roundRank('SEMI FINAL')).toEqual({ stage: 'knockout', size: 4 });
    expect(roundRank('semifinals')).toEqual({ stage: 'knockout', size: 4 });
    expect(roundRank('Quarter Final')).toEqual({ stage: 'knockout', size: 8 });
    expect(roundRank('quarterfinals')).toEqual({ stage: 'knockout', size: 8 });
    expect(roundRank('round-of-16')).toEqual({ stage: 'knockout', size: 16 });
    expect(roundRank('8th Finals')).toEqual({ stage: 'knockout', size: 16 });
    expect(roundRank('1/8-finals')).toEqual({ stage: 'knockout', size: 16 });
    expect(roundRank('Third-Place')).toEqual({ stage: 'third', size: null });
    expect(roundRank('playoffs')).toEqual({ stage: 'qualifying', size: null });
    expect(roundRank('3rd Round')).toEqual({ stage: 'qualifying', size: null });
  });
  it('never calls an unknown or empty name a knockout round', () => {
    expect(roundRank('Apertura - 4').stage).toBe('league');
    expect(roundRank('').stage).toBe('league');
    expect(roundRank(null).stage).toBe('league');
    expect(roundRank('Round of 24')).toEqual({ stage: 'qualifying', size: null });
  });
});

describe('single-leg cup', () => {
  // Eight teams; the first semi-final goes to penalties.
  const cup = () => [
    fx('Quarter-finals', '2026-03-01', 'A', 2, 0, 'B'), fx('Quarter-finals', '2026-03-01', 'C', 0, 1, 'D'),
    fx('Quarter-finals', '2026-03-02', 'E', 3, 1, 'F'), fx('Quarter-finals', '2026-03-02', 'G', 1, 2, 'H', { status_short: 'AET', et: [0, 1] }),
    fx('Semi-finals', '2026-04-01', 'D', 1, 1, 'A', pens(3, 4)), fx('Semi-finals', '2026-04-02', 'E', 2, 0, 'H'),
    fx('Final', '2026-05-01', 'A', 1, 2, 'E'),
  ];
  it('builds three full rounds from the final back', () => {
    const k = cupKnockout(cup(), link);
    const b = k.bracket!;
    expect(b.rounds.map((r) => r.label)).toEqual(['Quarter-finals', 'Semi-finals', 'Final']);
    expect(b.rounds.map((r) => r.games.length)).toEqual([4, 2, 1]);
    expect(b.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([4, 2, 1]);
    expect(b.teams).toBe(8);
    expect(b.champion?.name).toBe('E');
    expect(b.complete).toBe(true);
    expect(k.third_place).toBeNull();
    expect(k.preliminary).toEqual([]);
    // The final's home side came through position 1, its away side through position 2; each semi-final's sides the same.
    expect(b.rounds[1]!.games.map(names)).toEqual(['D v A', 'E v H']);
    expect(b.rounds[0]!.games.map(names)).toEqual(['C v D', 'A v B', 'E v F', 'G v H']);
    // Every winner is in the game its position feeds.
    for (let r = 0; r < 2; r++) b.rounds[r]!.games.forEach((g, i) => {
      const next = b.rounds[r + 1]!.games[Math.floor(i / 2)]!;
      expect([next.home!.name, next.away!.name]).toContain(winner(g));
    });
  });
  it('a game level after extra time goes to the shootout winner', () => {
    const semi = cupKnockout(cup(), link).bracket!.rounds[1]!.games[0]!;
    expect(semi.home!.score).toBe(1); expect(semi.away!.score).toBe(1);
    expect(winner(semi)).toBe('A');
    expect(semi.pens).toEqual([3, 4]);
    expect(semi.shootout).toBe(true); expect(semi.overtime).toBe(true);
    expect(semi.legs).toBeUndefined();
  });
  it('marks extra time without a shootout, and links each game to its match', () => {
    const b = cupKnockout(cup(), link).bracket!;
    const g = b.rounds[0]!.games[3]!;
    expect(g.overtime).toBe(true); expect(g.shootout).toBe(false); expect(g.pens).toBeUndefined();
    expect(g.to).toBe('/pro/matches/2026-03-02-g-vs-h');
    expect(cupKnockout(cup(), (s) => `/intl/matches/${s}`).bracket!.rounds[2]!.games[0]!.to).toBe('/intl/matches/2026-05-01-a-vs-e');
  });
  it('a level game with no shootout stored goes to the side that plays on', () => {
    const rows = cup();
    rows[4] = fx('Semi-finals', '2026-04-01', 'D', 1, 1, 'A');
    const semi = cupKnockout(rows, link).bracket!.rounds[1]!.games[0]!;
    expect(winner(semi)).toBe('A');
    expect(semi.pens).toBeUndefined();
  });
});

describe('two-legged ties', () => {
  const rows = () => [
    // A v B: 1-2 away, 3-1 at home: A on aggregate 4-3. The tie's home side is the first leg's (B).
    fx('Semi-finals', '2026-04-01', 'B', 2, 1, 'A'), fx('Semi-finals', '2026-04-08', 'A', 3, 1, 'B'),
    // C v D: 1-0 and 0-1, level at 1-1; D win the second-leg shootout 5-4 (D at home in it).
    fx('Semi-finals', '2026-04-02', 'C', 1, 0, 'D'), fx('Semi-finals', '2026-04-09', 'D', 1, 0, 'C', pens(5, 4)),
    fx('Final', '2026-05-01', 'A', 0, 1, 'D'),
  ];
  it('merges the legs into one game with the aggregate score', () => {
    const b = cupKnockout(rows(), link).bracket!;
    expect(b.rounds.map((r) => r.games.length)).toEqual([2, 1]);
    const g = b.rounds[0]!.games[0]!;
    expect(names(g)).toBe('B v A');
    expect([g.home!.score, g.away!.score]).toEqual([3, 4]);
    expect(winner(g)).toBe('A');
    expect(g.legs).toEqual([{ home: 2, away: 1, date: '2026-04-01T19:00:00+00:00' }, { home: 1, away: 3, date: '2026-04-08T19:00:00+00:00' }]);
    expect(g.pens).toBeUndefined(); expect(g.shootout).toBe(false);
    // The card opens the deciding leg.
    expect(g.to).toBe('/pro/matches/2026-04-08-a-vs-b');
    expect(g.date).toBe('2026-04-08T19:00:00+00:00');
  });
  it('level on aggregate: the second-leg shootout decides, turned to the first leg\'s home side', () => {
    const g = cupKnockout(rows(), link).bracket!.rounds[0]!.games[1]!;
    expect(names(g)).toBe('C v D');
    expect([g.home!.score, g.away!.score]).toEqual([1, 1]);
    expect(g.pens).toEqual([4, 5]);
    expect(winner(g)).toBe('D');
    expect(g.shootout).toBe(true); expect(g.overtime).toBe(true);
  });
  it('the champion comes from the final', () => {
    const b = cupKnockout(rows(), link).bracket!;
    expect(b.champion?.name).toBe('D');
    expect(b.teams).toBe(4);
  });
  it('level on aggregate with nothing else stored: the side in the next round', () => {
    const r = rows();
    r[3] = fx('Semi-finals', '2026-04-09', 'D', 1, 0, 'C');
    expect(winner(cupKnockout(r, link).bracket!.rounds[0]!.games[1]!)).toBe('D');
    // With no next round to look at there is no winner.
    const [tie] = tiesOf([r[2]!, r[3]!]);
    expect(tieResult(tie!).winner).toBeNull();
    expect(tieResult(tie!, (id) => id === tid('C')).winner).toBe('home');
  });
  it('between the legs the tie is not final and opens the leg to come', () => {
    const r = [fx('Semi-finals', '2026-04-01', 'B', 2, 1, 'A'), fx('Semi-finals', '2026-04-08', 'A', null, null, 'B'), fx('Semi-finals', '2026-04-02', 'C', 1, 0, 'D'), fx('Semi-finals', '2026-04-09', 'D', null, null, 'C')];
    const b = cupKnockout(r, link).bracket!;
    const g = b.rounds[0]!.games[0]!;
    expect(g.status).toBe('scheduled');
    expect(winner(g)).toBeNull();
    expect(g.to).toBe('/pro/matches/2026-04-08-a-vs-b');
    expect(b.rounds[1]!.games).toEqual([null]);
  });
  it('a best-of-three series is scored in games won', () => {
    const r = [fx('Semi-finals', '2026-04-01', 'A', 1, 0, 'B'), fx('Semi-finals', '2026-04-05', 'B', 3, 0, 'A'), fx('Semi-finals', '2026-04-09', 'A', 1, 1, 'B', pens(4, 2))];
    const g = cupKnockout(r, link).bracket!.rounds[0]!.games[0]!;
    expect(g.series).toBe(true);
    expect([g.home!.score, g.away!.score]).toEqual([2, 1]);
    expect(winner(g)).toBe('A');
    expect(g.legs).toHaveLength(3);
  });
});

describe('third place, groups, unfinished brackets and preliminary rounds', () => {
  it('the third-place game stands apart from the bracket', () => {
    const k = cupKnockout([
      fx('Semi-finals', '2026-07-01', 'A', 2, 0, 'B'), fx('Semi-finals', '2026-07-02', 'C', 0, 1, 'D'),
      fx('3rd Place Final', '2026-07-05', 'B', 2, 1, 'C'), fx('Final', '2026-07-06', 'A', 1, 0, 'D'),
    ], link);
    expect(names(k.third_place)).toBe('B v C');
    expect(winner(k.third_place)).toBe('B');
    expect(k.bracket!.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([2, 1]);
    expect(k.bracket!.teams).toBe(4);
    expect(k.bracket!.champion?.name).toBe('A');
    // A semi-final loser turning up in the third-place game is not "playing on".
    const level = cupKnockout([fx('Semi-finals', '2026-07-01', 'A', 1, 1, 'B'), fx('Semi-finals', '2026-07-02', 'C', 0, 1, 'D'), fx('Third place', '2026-07-05', 'B', 2, 1, 'C')], link);
    expect(winner(level.bracket!.rounds[0]!.games.find((g) => names(g) === 'A v B')!)).toBeNull();
  });
  it('group games are ignored and the knockout rounds built', () => {
    const k = cupKnockout([
      fx('Group Stage - 1', '2026-06-01', 'A', 1, 0, 'C'), fx('Group Stage - 1', '2026-06-01', 'B', 1, 1, 'D'),
      fx('Group Stage - 2', '2026-06-05', 'A', 2, 2, 'D'), fx('Group Stage - 2', '2026-06-05', 'B', 0, 1, 'C'),
      fx('Group A', '2026-06-09', 'A', 0, 0, 'B'),
      fx('Semi-finals', '2026-07-01', 'A', 2, 0, 'D'), fx('Semi-finals', '2026-07-02', 'C', 0, 1, 'B'),
      fx('Final', '2026-07-06', 'A', 1, 3, 'B'),
    ], link);
    expect(k.bracket!.rounds.map((r) => r.label)).toEqual(['Semi-finals', 'Final']);
    expect(k.bracket!.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([2, 1]);
    expect(k.bracket!.champion?.name).toBe('B');
    expect(k.preliminary).toEqual([]);
  });
  it('a competition with no knockout round has no bracket', () => {
    const k = cupKnockout([fx('Regular Season - 1', '2026-06-01', 'A', 1, 0, 'C'), fx('Group Stage - 1', '2026-06-01', 'B', 1, 1, 'D')], link);
    expect(k).toEqual({ bracket: null, halves: null, third_place: null, preliminary: [] });
  });
  it('an unfinished bracket: later rounds empty, no champion', () => {
    const k = cupKnockout([
      fx('Quarter-finals', '2026-03-01', 'A', 2, 0, 'B'), fx('Quarter-finals', '2026-03-01', 'C', 0, 1, 'D'),
      fx('Quarter-finals', '2026-03-02', 'E', null, null, 'F'), fx('Quarter-finals', '2026-03-02', 'G', null, null, 'H'),
    ], link);
    const b = k.bracket!;
    expect(b.rounds.map((r) => r.label)).toEqual(['Quarter-finals', 'Semi-finals', 'Final']);
    expect(b.rounds[0]!.games.filter(Boolean)).toHaveLength(4);
    expect(b.rounds[1]!.games).toEqual([null, null]);
    expect(b.rounds[2]!.games).toEqual([null]);
    expect(b.champion).toBeNull();
    expect(b.complete).toBe(false);
    expect(b.rounds[0]!.games.map((g) => g!.status)).toEqual(['final', 'final', 'scheduled', 'scheduled']);
  });
  it('an unfinished bracket with the next round drawn keeps the feeders under each game', () => {
    const k = cupKnockout([
      fx('Quarter-finals', '2026-03-01', 'A', 2, 0, 'B'), fx('Quarter-finals', '2026-03-01', 'C', 0, 1, 'D'),
      fx('Quarter-finals', '2026-03-02', 'E', 1, 0, 'F'), fx('Quarter-finals', '2026-03-02', 'G', 0, 2, 'H'),
      fx('Semi-finals', '2026-04-01', 'H', null, null, 'E'), fx('Semi-finals', '2026-04-01', 'A', null, null, 'D'),
    ], link);
    const b = k.bracket!;
    expect(b.rounds[2]!.games).toEqual([null]);
    b.rounds[1]!.games.forEach((g, i) => {
      expect(g).not.toBeNull();
      expect(winner(b.rounds[0]!.games[2 * i]!)).toBe(g!.home!.name);
      expect(winner(b.rounds[0]!.games[2 * i + 1]!)).toBe(g!.away!.name);
    });
    expect(b.complete).toBe(false);
  });
  it('a play-off round and numbered rounds go to preliminary, oldest first', () => {
    const k = cupKnockout([
      fx('1st Round', '2026-01-10', 'P', 1, 0, 'Q'),
      // Two-legged play-offs for two of the four semi-final places.
      fx('Knockout Round Play-offs', '2026-02-01', 'A', 1, 0, 'P'), fx('Knockout Round Play-offs', '2026-02-08', 'P', 0, 2, 'A'),
      fx('Knockout Round Play-offs', '2026-02-01', 'B', 0, 0, 'R'), fx('Knockout Round Play-offs', '2026-02-08', 'R', 1, 0, 'B'),
      fx('Semi-finals', '2026-04-01', 'A', 2, 0, 'C'), fx('Semi-finals', '2026-04-02', 'R', 0, 1, 'D'),
      fx('Final', '2026-05-01', 'A', 1, 0, 'D'),
    ], link);
    expect(k.bracket!.rounds.map((r) => r.label)).toEqual(['Semi-finals', 'Final']);
    expect(k.preliminary.map((p) => p.label)).toEqual(['1st Round', 'Knockout Round Play-offs']);
    expect(k.preliminary[0]!.games.map(names)).toEqual(['P v Q']);
    const po = k.preliminary[1]!.games;
    expect(po.map(names)).toEqual(['A v P', 'B v R']);
    expect(po.map(winner)).toEqual(['A', 'R']);
    expect([po[0]!.home!.score, po[0]!.away!.score]).toEqual([3, 0]);
    expect(po[0]!.legs).toHaveLength(2);
    expect(po.map((g) => g.position)).toEqual([1, 2]);
  });
  it('a named round that is not full (byes, or half the places) is preliminary too', () => {
    // A "Round of 16" of four ties feeding full quarter-finals with four seeded teams.
    const k = cupKnockout([
      fx('Round of 16', '2026-02-01', 'I', 1, 0, 'J'), fx('Round of 16', '2026-02-01', 'K', 0, 1, 'L'), fx('Round of 16', '2026-02-02', 'M', 2, 0, 'N'), fx('Round of 16', '2026-02-02', 'O', 0, 3, 'P'),
      fx('Quarter-finals', '2026-03-01', 'A', 2, 0, 'I'), fx('Quarter-finals', '2026-03-01', 'B', 0, 1, 'L'),
      fx('Quarter-finals', '2026-03-02', 'C', 3, 1, 'M'), fx('Quarter-finals', '2026-03-02', 'D', 1, 2, 'P'),
    ], link);
    expect(k.bracket!.rounds.map((r) => r.label)).toEqual(['Quarter-finals', 'Semi-finals', 'Final']);
    expect(k.preliminary.map((p) => [p.label, p.games.length])).toEqual([['Round of 16', 4]]);
  });
  it('round names that cannot be right (two "finals") draw no bracket', () => {
    const k = cupKnockout([fx('Finals', '2026-05-01', 'A', 1, 0, 'B'), fx('Finals', '2026-05-01', 'C', 1, 0, 'D')], link);
    expect(k.bracket).toBeNull();
    expect(k.preliminary.map((p) => p.games.length)).toEqual([2]);
  });
  it('cancelled fixtures are left out', () => {
    const k = cupKnockout([fx('Final', '2026-05-01', 'A', null, null, 'B', { status: 'cancelled' }), fx('Final', '2026-05-08', 'A', 2, 1, 'B')], link);
    expect(k.bracket!.rounds[0]!.games[0]!.legs).toBeUndefined();
    expect(k.bracket!.champion?.name).toBe('A');
  });
});

describe('real competitions (latest 30 results each)', () => {
  it('World Cup 2026: round of 16 to the final, extra time, a shootout and the third-place game', () => {
    const k = cupKnockout(real.world_cup_2026!, (s) => `/intl/matches/${s}`);
    const b = k.bracket!;
    // The 30-result window holds 14 of the 16 round-of-32 games, so that round is not full here and is listed.
    expect(b.rounds.map((r) => r.label)).toEqual(['Round of 16', 'Quarter-finals', 'Semi-finals', 'Final']);
    expect(b.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([8, 4, 2, 1]);
    expect(k.preliminary.map((p) => [p.label, p.games.length])).toEqual([['Round of 32', 14]]);
    expect(b.champion?.name).toBe('Spain');
    expect(b.teams).toBe(16);
    const final = b.rounds[3]!.games[0]!;
    expect(final.overtime).toBe(true); expect(final.shootout).toBe(false);
    expect(final.to).toBe('/intl/matches/2026-07-19-spain-vs-argentina');
    const sui = b.rounds[0]!.games.find((g) => g!.home!.name === 'Switzerland')!;
    expect(sui.pens).toEqual([4, 3]); expect(winner(sui)).toBe('Switzerland');
    expect(names(k.third_place)).toBe('France v England');
    expect(winner(k.third_place)).toBe('England');
    for (let r = 0; r < 3; r++) b.rounds[r]!.games.forEach((g, i) => {
      const next = b.rounds[r + 1]!.games[Math.floor(i / 2)]!;
      expect([next.home!.name, next.away!.name], `${b.rounds[r]!.label} ${names(g)}`).toContain(winner(g));
    });
  });
  it('Champions League 2025: two-legged ties on aggregate, a final on penalties', () => {
    const k = cupKnockout(real.champions_league_2025!, link);
    const b = k.bracket!;
    expect(b.rounds.map((r) => r.label)).toEqual(['Round of 16', 'Quarter-finals', 'Semi-finals', 'Final']);
    expect(b.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([8, 4, 2, 1]);
    // The play-off round (the source names it "Round of 32": 8 ties for 8 of the 16 places) is not part of the tree.
    expect(k.preliminary.map((p) => p.label)).toEqual(['Round of 32']);
    const semi = b.rounds[2]!.games.find((g) => g!.home!.name === 'Paris Saint Germain')!;
    expect(names(semi)).toBe('Paris Saint Germain v Bayern München');
    expect([semi.home!.score, semi.away!.score]).toEqual([6, 5]);
    expect(semi.legs).toHaveLength(2);
    const final = b.rounds[3]!.games[0]!;
    expect(final.pens).toEqual([4, 3]); expect(final.legs).toBeUndefined();
    expect(b.champion?.name).toBe('Paris Saint Germain');
    for (let r = 0; r < 3; r++) b.rounds[r]!.games.forEach((g, i) => {
      const next = b.rounds[r + 1]!.games[Math.floor(i / 2)]!;
      expect([next.home!.name, next.away!.name], `${b.rounds[r]!.label} ${names(g)}`).toContain(winner(g));
    });
  });
  it('Leagues Cup 2026: a group stage, then eight teams, a semi-final on penalties and a third-place game', () => {
    const k = cupKnockout(real.leagues_cup_2026!, link);
    const b = k.bracket!;
    expect(b.rounds.map((r) => r.label)).toEqual(['Quarter-finals', 'Semi-finals', 'Final']);
    expect(b.rounds.map((r) => r.games.filter(Boolean).length)).toEqual([4, 2, 1]);
    expect(k.preliminary).toEqual([]);
    const semi = b.rounds[1]!.games.find((g) => g!.home!.name === 'Club America')!;
    expect(semi.pens).toEqual([4, 5]); expect(winner(semi)).toBe('Monterrey');
    expect(b.champion?.name).toBe('Toluca');
    expect(names(k.third_place)).toBe('Leon v Club America');
  });
});

describe('MLS Cup Playoffs 2026 (the format: series, seeds, conference halves)', () => {
  // The real results (plaibook.live data, 2026-12-01): a wild card each side, then a best-of-three Round One where a
  // game level after 90 minutes goes straight to a shootout. Three series were 1-1 with Game 3 still to play.
  const SEEDS: [string, number, string][] = [
    ['Nashville', 1, 'Eastern Conference'], ['Miami', 2, 'Eastern Conference'], ['New England', 3, 'Eastern Conference'], ['Chicago', 4, 'Eastern Conference'],
    ['Charlotte', 5, 'Eastern Conference'], ['Philadelphia', 6, 'Eastern Conference'], ['Columbus', 7, 'Eastern Conference'], ['Orlando', 8, 'Eastern Conference'], ['Cincinnati', 9, 'Eastern Conference'],
    ['Vancouver', 1, 'Western Conference'], ['Dallas', 2, 'Western Conference'], ['St. Louis', 3, 'Western Conference'], ['San Jose', 4, 'Western Conference'],
    ['Houston', 5, 'Western Conference'], ['LAFC', 6, 'Western Conference'], ['Portland', 7, 'Western Conference'], ['Seattle', 8, 'Western Conference'], ['RSL', 9, 'Western Conference'],
  ];
  const seeds = () => new Map(SEEDS.map(([n, s, g]) => [tid(n), { seed: s, group: g }]));
  const opts = () => ({ labels: { 32: 'Wild Card', 16: 'Round One', 8: 'Conference Semifinals', 4: 'Conference Finals', 2: 'MLS Cup' }, bestOf: { 16: 3 }, seeds: seeds() });
  const R1 = 'Round of 16';
  const rows = (): CupFixture[] => [
    fx('Round of 32', '2026-11-19', 'Orlando', 1, 3, 'Cincinnati'), fx('Round of 32', '2026-11-19', 'Seattle', 1, 1, 'RSL', pens(2, 4)),
    fx(R1, '2026-11-21', 'New England', 2, 0, 'Philadelphia'), fx(R1, '2026-11-21', 'Dallas', 3, 0, 'Portland'), fx(R1, '2026-11-21', 'Miami', 0, 3, 'Columbus'),
    fx(R1, '2026-11-22', 'Nashville', 0, 1, 'Cincinnati'), fx(R1, '2026-11-22', 'Chicago', 1, 2, 'Charlotte'), fx(R1, '2026-11-22', 'Vancouver', 2, 0, 'RSL'),
    fx(R1, '2026-11-23', 'St. Louis', 3, 2, 'LAFC'), fx(R1, '2026-11-24', 'San Jose', 2, 1, 'Houston'),
    fx(R1, '2026-11-27', 'Columbus', 1, 0, 'Miami'), fx(R1, '2026-11-27', 'RSL', 0, 1, 'Vancouver'), fx(R1, '2026-11-28', 'Charlotte', 2, 1, 'Chicago'),
    fx(R1, '2026-11-28', 'Houston', 3, 2, 'San Jose'), fx(R1, '2026-11-28', 'Philadelphia', 1, 0, 'New England'), fx(R1, '2026-11-28', 'Cincinnati', 1, 0, 'Nashville'),
    fx(R1, '2026-11-28', 'LAFC', 4, 1, 'St. Louis'), fx(R1, '2026-11-28', 'Portland', 2, 2, 'Dallas', pens(3, 5)),
    // Game 3s, to play.
    fx(R1, '2026-12-02', 'New England', null, null, 'Philadelphia'), fx(R1, '2026-12-02', 'St. Louis', null, null, 'LAFC'), fx(R1, '2026-12-02', 'San Jose', null, null, 'Houston'),
  ];
  const first = (k: ReturnType<typeof cupKnockout>) => k.bracket!.rounds[0]!.games;
  const find = (k: ReturnType<typeof cupKnockout>, team: string) => first(k).find((g) => g?.home?.name === team || g?.away?.name === team)!;

  it('names the rounds as MLS does and lists the wild card before the bracket', () => {
    const k = cupKnockout(rows(), link, opts());
    expect(k.bracket!.rounds.map((r) => r.label)).toEqual(['Round One', 'Conference Semifinals', 'Conference Finals', 'MLS Cup']);
    expect(k.preliminary.map((p) => p.label)).toEqual(['Wild Card']);
    expect(k.preliminary[0]!.games.map(winner)).toEqual(['Cincinnati', 'RSL']);
    expect(k.halves).toEqual(['Eastern Conference', 'Western Conference']);
  });
  it('a 2-0 sweep is over without its third game; a 1-1 series is still on', () => {
    const k = cupKnockout(rows(), link, opts());
    const nsh = find(k, 'Nashville');
    expect(nsh.series).toBe(true); expect(nsh.status).toBe('final');
    expect([nsh.home!.score, nsh.away!.score]).toEqual([0, 2]); expect(winner(nsh)).toBe('Cincinnati');
    const ne = find(k, 'New England');
    expect(ne.status).toBe('scheduled'); expect([ne.home!.score, ne.away!.score]).toEqual([1, 1]); expect(winner(ne)).toBeNull();
    expect(ne.legs).toHaveLength(3);
    // The card opens Game 3, the next to play.
    expect(ne.to).toBe('/pro/matches/2026-12-02-new england-vs-philadelphia');
  });
  it('a game won in the shootout counts as a win (Dallas at Portland)', () => {
    const dal = find(cupKnockout(rows(), link, opts()), 'Dallas');
    expect([dal.home!.score, dal.away!.score]).toEqual([2, 0]); expect(winner(dal)).toBe('Dallas');
    expect(dal.legs).toHaveLength(2);
  });
  it('places Round One by seed, East on top: 1 / 4-5 / 2-7 / 3-6, then the West', () => {
    const k = cupKnockout(rows(), link, opts());
    expect(first(k).map((g) => g!.home!.seed)).toEqual([1, 4, 2, 3, 1, 4, 2, 3]);
    expect(first(k).map((g) => g!.home!.name)).toEqual(['Nashville', 'Chicago', 'Miami', 'New England', 'Vancouver', 'San Jose', 'Dallas', 'St. Louis']);
  });
  it('puts each conference semifinal under the two series it follows', () => {
    const r = rows();
    r.push(fx('Quarter-finals', '2026-12-05', 'Columbus', null, null, 'New England'), fx('Quarter-finals', '2026-12-06', 'Charlotte', null, null, 'Cincinnati'));
    const semis = cupKnockout(r, link, opts()).bracket!.rounds[1]!.games;
    expect(semis.map(names)).toEqual(['Charlotte v Cincinnati', 'Columbus v New England', null, null]);
    expect(semis[0]!.feeds).toEqual([1, 2]);
  });
  it('a series the source has not marked best of three still counts games (old behaviour without a format)', () => {
    const k = cupKnockout(rows(), link);
    expect(k.halves).toBeNull();
    expect(k.bracket!.rounds.map((r) => r.label)).toEqual(['Round of 16', 'Quarter-finals', 'Semi-finals', 'Final']);
  });
});
