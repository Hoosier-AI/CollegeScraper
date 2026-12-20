import { describe, expect, it } from 'vitest';

import { homeTeam, pickPhoto, teamLook, type PhotoCandidates } from '../../src/photos/teamLook.js';
import { homeRank } from '../../src/jobs/pro/photoLooks.js';

const none: PhotoCandidates = { club: null, clubPx: null, commons: null, commonsPx: null, provider: null, providerPx: null };
const c = (o: Partial<PhotoCandidates>): PhotoCandidates => ({ ...none, ...o });
const club = (n: number, px = 512) => c({ club: `club${n}`, clubPx: px });
const prov = (n: number) => c({ provider: `prov${n}`, providerPx: 150 });
const commons = (n: number) => c({ commons: `commons${n}`, commonsPx: 512 });
const silhouette = (n: number) => c({ provider: `sil${n}`, providerPx: null });

describe('one photo look per team (Evan, 2026-12-19)', () => {
  it('a team with a club page shows club photos; a player the page misses gets the provider headshot, not Commons', () => {
    const gap = c({ provider: 'p9', providerPx: 150, commons: 'c9', commonsPx: 1024 });
    const squad = [club(1), club(2), club(3), gap];
    const look = teamLook(squad, true);
    expect(look).toBe('club');
    expect(pickPhoto(gap, look)).toEqual({ photo: 'p9', source: 'provider', px: 150 });
  });

  it('a small club photo beats a sharper Commons one when the team look is club', () => {
    const p = c({ club: 'small', clubPx: 230, commons: 'big', commonsPx: 1024, provider: 'p', providerPx: 150 });
    expect(pickPhoto(p, 'club')).toEqual({ photo: 'small', source: 'club', px: 230 });
  });

  it('a team without a club page shows the provider headshots; Commons only for a silhouette', () => {
    const squad = [prov(1), prov(2), c({ provider: 'p3', providerPx: 150, commons: 'c3', commonsPx: 800 }), c({ commons: 'c4', commonsPx: 800, provider: 'sil', providerPx: null })];
    const look = teamLook(squad, false);
    expect(look).toBe('provider');
    expect(pickPhoto(squad[2]!, look).source).toBe('provider');
    expect(pickPhoto(squad[3]!, look)).toEqual({ photo: 'c4', source: 'commons', px: 800 });
  });

  it('club photos are not the look on a team without a page we read (a club photo from an old team)', () => {
    expect(teamLook([club(1), club(2), prov(3), prov(4)], false)).toBe('provider');
  });

  it('a club page that gave under 40% of the squad a photo does not set the look', () => {
    const squad = [club(1), prov(2), prov(3), prov(4), prov(5)];
    expect(teamLook(squad, true)).toBe('provider');
    expect(teamLook([club(1), club(2), prov(3), prov(4), prov(5)], true)).toBe('club');
  });

  it('with neither club nor provider at 40%, the source covering most wins', () => {
    expect(teamLook([commons(1), commons(2), silhouette(3), silhouette(4), prov(5)], false)).toBe('commons');
    expect(teamLook([silhouette(1), none], false)).toBeNull();
    expect(teamLook([], true)).toBeNull();
  });

  it('a silhouette is never picked, and nobody with no photo gets one', () => {
    expect(pickPhoto(silhouette(1), 'provider')).toEqual({ photo: null, source: null, px: null });
    expect(pickPhoto(none, 'club').photo).toBeNull();
  });

  it('fallback order without a look: club, provider, Commons', () => {
    expect(pickPhoto(c({ commons: 'c', commonsPx: 600, provider: 'p', providerPx: 150 }), null).source).toBe('provider');
  });

  it('a player in two squads follows the first team over the reserve side', () => {
    expect(homeRank(253, 'USA')).toBe(0);
    expect(homeRank(909, 'USA')).toBe(1);
    expect(homeRank(16, 'World')).toBe(2);
    expect(homeTeam([{ teamId: 9000, rank: 1 }, { teamId: 1600, rank: 0 }])).toBe(1600);
    expect(homeTeam([{ teamId: 20, rank: 0 }, { teamId: 10, rank: 0 }])).toBe(10);
    expect(homeTeam([])).toBeNull();
  });
});
