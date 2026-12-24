import { describe, expect, it } from 'vitest';
import { isDeputyTitle, isHeadRow } from '../../src/normalize/coachTitle.js';

describe('coach titles', () => {
  it('a deputy is not the head coach', () => {
    for (const t of ['Associate Head Coach', 'Assoc. Head Coach', 'Assistant Head Coach', "Associate Women's Soccer Head Coach", 'Associate Head Coach / Recruiting Coordinator']) expect(isDeputyTitle(t), t).toBe(true);
  });
  it('a head coach with a second job, or in charge for now, still is', () => {
    for (const t of ['Head Coach', 'Interim Head Coach', 'Acting Head Coach', 'Athletics Assistant / Head Coach', 'Associate Athletic Director, Head Coach', 'Assistant Coach', null]) expect(isDeputyTitle(t), String(t)).toBe(false);
  });
  it('stored rows are read with their title', () => {
    expect(isHeadRow({ is_head: true, title: 'Associate Head Coach' })).toBe(false);
    expect(isHeadRow({ is_head: true, title: null })).toBe(true);
    expect(isHeadRow({ is_head: false, title: 'Head Coach' })).toBe(false);
  });
});
