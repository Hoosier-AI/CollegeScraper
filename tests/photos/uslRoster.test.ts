import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NAMED_SITES, SE_API_SITES, USL_SITES, parseSportsEngineRoster, wpPhotoUrl } from '../../src/sources/clubs/usl.js';
import { PERSON_SITES } from '../../src/sources/clubs/schemaPeople.js';
import { LIGAMXF_SITES } from '../../src/sources/clubs/ligamxf.js';
import { MLS_SITES, matchCard, rosterUrl } from '../../src/sources/clubs/mls.js';
import { NWSL_SITES, nameFromAlt, originalUrl, parseNamedImages } from '../../src/sources/clubs/nwsl.js';
import { hasClubPage } from '../../src/jobs/pro/photos.js';

const html = readFileSync(new URL('../../fixtures/clubs/usl-se-roster.html', import.meta.url), 'utf8');

describe('USL club roster page (SportsEngine)', () => {
  const imgs = parseSportsEngineRoster(html, 'https://www.sacrepublicfc.com/roster/');
  it('reads named photos and cards, at 1,200 px, and never the network menu crests or the club logo', () => {
    expect(imgs.map((i) => i.name)).toEqual(['Chris Tiao', 'Finn McRobb', 'Rohan Chivukula', 'Michel Benítez', 'Da’vian Kimbrough', 'Joshua Drack']);
    expect(imgs.find((i) => i.name === 'Rohan Chivukula')?.url).toBe('https://www.sacrepublicfc.com/wp-content/uploads/sites/33/2026/02/ChivukulaRohan_home.png?w=1200');
    expect(imgs.find((i) => i.name === 'Joshua Drack')?.url).toMatch(/\?w=1200$/);
    expect(imgs.find((i) => i.name === 'Chris Tiao')?.url).toBe('https://www.oneknoxsc.com/wp-content/uploads/sites/77/2026/02/TiaoChris.jpg?w=1200');
    expect(imgs.some((i) => /crop=1|plugins/.test(i.url) || /FC$/.test(i.name))).toBe(false);
  });
  it('matches squad players through the shared card matcher', () => {
    const cards = imgs.map((i) => ({ name: i.name, number: null, asset: i.url }));
    expect(matchCard(cards, { display_name: 'M. Benitez', last_name: 'Benítez' })?.name).toBe('Michel Benítez');
    expect(matchCard(cards, { display_name: 'Chris Tiao' })?.asset).toContain('TiaoChris');
  });
  it('keeps the upload and drops a crop when sizing', () => {
    expect(wpPhotoUrl('https://x.com/wp-content/uploads/sites/1/a.jpg?resize=240,300&crop=1', 'https://x.com/')).toBe('https://x.com/wp-content/uploads/sites/1/a.jpg?w=1200');
    expect(wpPhotoUrl('https://cdn.other.com/a.jpg?w=300', 'https://x.com/')).toBe('https://cdn.other.com/a.jpg?w=300');
  });
});

describe('club page registry', () => {
  it('reads club domains only, never a league site', () => {
    const all = [...Object.values(MLS_SITES), ...Object.values(NWSL_SITES), ...Object.values(USL_SITES), ...Object.values(NAMED_SITES), ...Object.values(SE_API_SITES), ...Object.values(PERSON_SITES), ...Object.values(LIGAMXF_SITES).map((x) => x.url)];
    expect(all.some((u) => /mlssoccer\.com|mlsnextpro\.com|nwslsoccer\.com|ligamx\.net|ligafemenil\.mx|uslchampionship\.com|uslleagueone\.com|uslsuperleague\.com|usl\.com/.test(new URL(u).hostname))).toBe(false);
    expect(hasClubPage(4015)).toBe(true);
    expect(hasClubPage(1)).toBe(false);
  });
  it('fills a season into a per-season roster page', () => {
    expect(rosterUrl(MLS_SITES[4019]!, new Date('2026-12-07T12:00:00Z'))).toBe('https://www.sportingkc.com/skcii/roster/2026/index');
  });
});

describe('named images: descriptive alt text and Shopify files', () => {
  it('finds the name inside the alt text', () => {
    expect(nameFromAlt('Reign FC midfielder Sofia Huerta')).toBe('Sofia Huerta');
    expect(nameFromAlt('Reign FC goalkeeper Claudia Dickey in pink goalkeeper kit')).toBe('Claudia Dickey');
    expect(nameFromAlt('Holly Ward in Reign FC reflection kit')).toBe('Holly Ward');
    expect(nameFromAlt('Photo of Nahikari Garcia')).toBe('Nahikari Garcia');
    expect(nameFromAlt('Naomi Eto Player photo')).toBe('Naomi Eto');
    expect(nameFromAlt('Jaelin Howell')).toBe('Jaelin Howell');
  });
  it('reads a Reign card and a Boston Legacy file at full size', () => {
    const reign = parseNamedImages('<img alt="Reign FC defender Sofia Huerta" data-src="https://images.squarespace-cdn.com/content/v1/6582/d6fc/Sofia-Huerta-Roster26.png">', 'https://www.reignfc.com/roster');
    expect(reign).toEqual([{ name: 'Sofia Huerta', url: 'https://images.squarespace-cdn.com/content/v1/6582/d6fc/Sofia-Huerta-Roster26.png' }]);
    expect(originalUrl('//bostonlegacyfc.com/cdn/shop/files/Nichelle_Prince_Roster_-_Kit_Web.png?v=1774539041&width=400', 'https://www.bostonlegacyfc.com/roster'))
      .toBe('https://bostonlegacyfc.com/cdn/shop/files/Nichelle_Prince_Roster_-_Kit_Web.png?v=1774539041');
  });
});
