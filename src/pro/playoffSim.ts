// Pure: a US pro playoff played out many times from where it stands (src/pro/bracket.ts's seeded bracket), each game
// from Plaibook Elo (the pro-elo job's ratings and draw model), so every team gets its chance of reaching each round and
// of the title. What is decided stays decided; a series carries on from its games won.
//   - a series (MLS Round One, best of three): the better seed is at home in games 1 and 3; a game level after 90
//     minutes goes straight to a shootout (a coin toss);
//   - a single game: the better seed at home (the final too: MLS Cup is hosted by the team with more points, which the
//     better seed stands in for, ties to the higher rating); level after 90 minutes, extra time and a shootout, which
//     the side favoured by the ratings wins a little more often than half.
import { expected, predict, type DrawModel } from '../sources/intl/elo.js';
import type { CupBracket, CupGame } from './bracket.js';

export const HOME_EDGE = 70; // Elo points, as the match pages use for pro games (src/match/flowQueries.ts)
const DEFAULT_RATING = 1500;

export interface SimTeam { id: string; seed: number | null; rating: number }
export interface SimOptions {
  /** Best of, per bracket round index (0 = the first round); missing = a single game. */
  bestOf: (number | null)[];
  sims?: number;
  rng?: () => number;
  model: DrawModel;
}
export interface SimResult {
  /** Team id -> chance of winning each bracket round (index i = reaching round i+1; the last = the title). */
  reach: Map<string, number[]>;
  alive: Map<string, boolean>;
  sims: number;
}

/** A small seeded generator (mulberry32), so a run's numbers can be repeated in tests. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Side = { id: string; seed: number | null };
const sideOf = (t: CupGame['home']): Side | null => (t?.id ? { id: t.id, seed: t.seed } : null);
const winnerOf = (g: CupGame | null | undefined): string | null => (g?.status === 'final' ? (g.home?.winner ? g.home.id : g.away?.winner ? g.away.id : null) : null);

export function simulatePlayoffs(bracket: CupBracket, ratings: Map<string, number>, opts: SimOptions): SimResult {
  const n = opts.sims ?? 20000;
  const rng = opts.rng ?? Math.random;
  const rounds = bracket.rounds;
  const R = rounds.length;
  const rating = (id: string) => ratings.get(id) ?? DEFAULT_RATING;
  const seedOf = new Map<string, number | null>();
  for (const r of rounds) for (const g of r.games) for (const s of [g?.home, g?.away]) if (s?.id) seedOf.set(s.id, s.seed);
  // Which side hosts: the better (lower) seed, then the higher rating.
  const hostFirst = (a: Side, b: Side): [Side, Side] => {
    const sa = a.seed ?? 99, sb = b.seed ?? 99;
    if (sa !== sb) return sa < sb ? [a, b] : [b, a];
    return rating(a.id) >= rating(b.id) ? [a, b] : [b, a];
  };
  /** One game, `home` at home: 1 = home won, 0 = away won, 0.5 = level after 90 minutes. */
  const play = (home: string, away: string): 1 | 0 | 0.5 => {
    const p = predict(expected(rating(home) + HOME_EDGE - rating(away)), opts.model);
    const x = rng();
    return x < p.win ? 1 : x < p.win + p.draw ? 0.5 : 0;
  };
  /** A single game to the end: extra time and a shootout lean a little to the favourite. */
  const single = (home: string, away: string): string => {
    const r = play(home, away);
    if (r !== 0.5) return r === 1 ? home : away;
    const lean = 0.5 + (expected(rating(home) + HOME_EDGE - rating(away)) - 0.5) * 0.3;
    return rng() < lean ? home : away;
  };
  /** A best-of series from games won so far; `top` hosts the odd games. */
  const series = (top: string, other: string, best: number, wonTop: number, wonOther: number, played: number): string => {
    const need = Math.floor(best / 2) + 1;
    let a = wonTop, b = wonOther, g = played;
    while (a < need && b < need) {
      g += 1;
      const home = g % 2 === 1 ? top : other, away = home === top ? other : top;
      const r = play(home, away);
      const homeWon = r === 1 || (r === 0.5 && rng() < 0.5);
      if ((home === top) === homeWon) a += 1; else b += 1;
    }
    return a >= need ? top : other;
  };

  // The fixed part: decided games, and the state of games under way (series games won).
  const fixed = rounds.map((r) => r.games.map((g) => winnerOf(g)));
  const reach = new Map<string, number[]>();
  const first = rounds[0]?.games ?? [];
  for (const g of first) for (const s of [g?.home, g?.away]) if (s?.id) reach.set(s.id, new Array(R).fill(0));

  for (let it = 0; it < n; it++) {
    let alive: (Side | null)[] = [];
    for (let i = 0; i < R; i++) {
      const games = rounds[i]!.games;
      const next: (Side | null)[] = [];
      for (let p = 1; p <= games.length; p++) {
        const g = games[p - 1] ?? null;
        // The two sides: the game's own, or the winners of the two positions that feed it.
        let a: Side | null, b: Side | null;
        if (i === 0) { a = sideOf(g?.home ?? null); b = sideOf(g?.away ?? null); }
        else { a = alive[2 * p - 2] ?? null; b = alive[2 * p - 1] ?? null; }
        if (!a || !b) { next.push(a ?? b); continue; }
        let w = fixed[i]![p - 1] ?? null;
        if (w && w !== a.id && w !== b.id) w = null; // the game drawn does not match the teams through (should not happen)
        if (!w) {
          const best = opts.bestOf[i] ?? null;
          const [top, other] = hostFirst(a, b);
          if (best && best > 1) {
            // Games won so far, read off the game itself when it is this pair's.
            let wt = 0, wo = 0, played = 0;
            if (g?.home?.id && g.away?.id && [g.home.id, g.away.id].includes(top.id) && [g.home.id, g.away.id].includes(other.id)) {
              const topHome = g.home.id === top.id;
              wt = (topHome ? g.home.score : g.away.score) ?? 0; wo = (topHome ? g.away.score : g.home.score) ?? 0;
              played = (g.legs ?? []).filter((l) => l.home != null && l.away != null).length;
            }
            w = series(top.id, other.id, best, wt, wo, played);
          } else w = single(top.id, other.id);
        }
        const won = w === a.id ? a : b;
        const row = reach.get(won.id);
        if (row) row[i] = row[i]! + 1;
        next.push(won);
      }
      alive = next;
    }
  }
  for (const [, v] of reach) for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  // Alive: not knocked out in a decided game.
  const out = new Set<string>();
  for (const r of rounds) for (const g of r.games) { const w = winnerOf(g); if (w) for (const s of [g!.home, g!.away]) if (s?.id && s.id !== w) out.add(s.id); }
  const aliveMap = new Map([...reach.keys()].map((id) => [id, !out.has(id)]));
  return { reach, alive: aliveMap, sims: n };
}
