import { expect, it } from 'vitest';
import { hasLookPhoto, type LookPlayer } from '../../src/jobs/pro/photoLooks.js';

const player = (over: Partial<LookPlayer>): LookPlayer => ({ id: 1, display_name: 'A B', photo: null, photo_source: null, photo_px: null, photo_provider: 'https://x/1.png', photo_provider_px: null, photo_club: null, photo_club_px: null, photo_commons: null, photo_commons_px: null, photo_checked_at: null, photo_blocked: false, birth_date: null, ...over });

it('the team-look audit counts only players the look has a photo of', () => {
  expect(hasLookPhoto(player({ photo_club: 'c', photo_club_px: 512 }), 'club')).toBe(true);
  // On a club-look team without a card on the club's page: a provider photo is their fallback, not a miss.
  expect(hasLookPhoto(player({ photo_provider_px: 150 }), 'club')).toBe(false);
  expect(hasLookPhoto(player({ photo_provider_px: 150 }), 'provider')).toBe(true);
  // The grey silhouette (no judged size) is not a photo.
  expect(hasLookPhoto(player({}), 'provider')).toBe(false);
  expect(hasLookPhoto(player({}), null)).toBe(false);
});
