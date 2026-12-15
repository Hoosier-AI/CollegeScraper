import { describe, expect, it } from 'vitest';
import { indexableAtPlainAddress, plainSeason } from '../src/seo/data.js';

describe('team plain-address season and indexability', () => {
  it('shows the current season when the program has it, else its latest', () => {
    expect(plainSeason([{ season: 2026 }, { season: 2025 }], 2026)).toBe(2026);
    expect(plainSeason([{ season: 2023 }, { season: 2024 }], 2026)).toBe(2024);
    expect(plainSeason([], 2026)).toBe(2026);
  });

  it('lists a team in the sitemap only when that season is an NCAA one', () => {
    // Left the NCAA: member before, not this season -> page is noindex, keep it out of the sitemap.
    expect(indexableAtPlainAddress([{ season: 2026, ncaa_member: false }, { season: 2024, ncaa_member: true }], 2026)).toBe(false);
    expect(indexableAtPlainAddress([{ season: 2026, ncaa_member: true }], 2026)).toBe(true);
    // No current row: the latest season decides.
    expect(indexableAtPlainAddress([{ season: 2025, ncaa_member: true }, { season: 2024, ncaa_member: false }], 2026)).toBe(true);
    expect(indexableAtPlainAddress([{ season: 2025, ncaa_member: false }, { season: 2023, ncaa_member: true }], 2026)).toBe(false);
    // Unknown membership counts as a member, as on the page (ncaa_member !== false).
    expect(indexableAtPlainAddress([{ season: 2026, ncaa_member: null }], 2026)).toBe(true);
    expect(indexableAtPlainAddress([], 2026)).toBe(false);
  });
});
