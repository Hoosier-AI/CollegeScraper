import { describe, expect, it } from 'vitest';
import { rawSidesWay } from '../../src/jobs/reconcileGames.js';

const s = (...k: string[]) => new Set(k);
const A = s('a1', 'a2', 'a3', 'a4', 'a5'), B = s('b1', 'b2', 'b3', 'b4', 'b5');

describe('rawSidesWay', () => {
  it('ties each raw side to the program whose roster it matches', () => {
    expect(rawSidesWay(A, B, A, B)).toBe('straight');
    expect(rawSidesWay(B, A, A, B)).toBe('crossed'); // Rockhurst / Fort Hays: the box score lists the teams the other way
  });
  it('a box score no roster explains is left alone', () => {
    expect(rawSidesWay(s('x1', 'x2', 'x3'), s('y1', 'y2'), A, B)).toBe('unexplained'); // another game's (Salisbury men, women's box)
  });
  it('a near tie is not acted on', () => {
    expect(rawSidesWay(s('a1', 'a2', 'a3', 'b1', 'b2'), s('b3', 'b4', 'a4'), A, B)).toBe('unclear'); // 5 one way, 3 the other
  });
});
