import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchCard, nameKey, parseAlt, parseMlsRoster, squareUrl } from '../../src/sources/clubs/mls.js';

const html = readFileSync(new URL('../../fixtures/clubs/mls-clt-roster.html', import.meta.url), 'utf8');

describe('MLS club roster page', () => {
  it('reads one card per player with the number and the photo asset', () => {
    const cards = parseMlsRoster(html);
    expect(cards.length).toBeGreaterThanOrEqual(2);
    expect(cards[0]).toEqual({ name: 'Kristijan Kahlina', number: 1, asset: 'mls-clt/cmrzol64fkeaz3v7mbe0' });
    // The Red Bulls' cards name the player first, then the number; a jpg asset under another transform is the same asset.
    expect(parseMlsRoster('<img alt="A.J. Marcucci | #1" src="https://images.mlssoccer.com/image/private/t_keep-aspect-ratio-e-mobile/f_auto/mls-rbny/kygk87ntkqwv69wlzw8w.jpg">')).toEqual([{ name: 'A.J. Marcucci', number: 1, asset: 'mls-rbny/kygk87ntkqwv69wlzw8w' }]);
    // A bare-named promo in a club folder reads as a card but matches no squad player.
    const promo = parseMlsRoster('<img alt="MNUFC Kitman Sale" src="https://images.mlssoccer.com/image/private/t_x/f_auto/mls-min/abc">');
    expect(matchCard(promo, { display_name: 'Kitman Diallo', last_name: 'Diallo' })).toBeNull();
    expect(parseMlsRoster('<img alt="Sale 50% off" src="https://images.mlssoccer.com/image/private/t_x/f_auto/mls-min/abc">')).toEqual([]);
    // CF Montréal: the surname from the file name; a surname matches a squad player through matchCard's last-name path.
    const mtl = parseMlsRoster('<img src=https://images.mlssoccer.com/image/upload/v1781541993/assets/mtl/Players_Cards/Vera_00_dyxh9h.png alt="Breza front"><img src=https://images.mlssoccer.com/image/upload/v1781541992/assets/mtl/Players_Cards/Vera_01_pfnzip.png alt="Breza back">');
    expect(mtl).toEqual([{ name: 'Vera', number: null, asset: 'https://images.mlssoccer.com/image/upload/v1781541993/assets/mtl/Players_Cards/Vera_00_dyxh9h.png' }]);
    expect(matchCard(mtl, { display_name: 'Luis Vera', last_name: 'Vera' })?.name).toBe('Vera');
    expect(squareUrl(cards[0]!.asset)).toBe('https://images.mlssoccer.com/image/private/t_editorial_squared_6_desktop_3x/f_png/mls-clt/cmrzol64fkeaz3v7mbe0.png');
  });
  it('matches a squad player by name, then by last name and number', () => {
    const cards = [{ name: 'Kristijan Kahlina', number: 1, asset: 'a/1' }, { name: 'Pep Biel', number: 10, asset: 'a/2' }, { name: 'Wilfried Zaha', number: 7, asset: 'a/3' }, { name: 'Brandt Bronico', number: 13, asset: 'a/4' }];
    expect(matchCard(cards, { display_name: 'Kristijan Kahlina' })?.asset).toBe('a/1');
    expect(matchCard(cards, { display_name: 'K. Kahlina', last_name: 'Kahlina' })?.asset).toBe('a/1');
    expect(matchCard(cards, { display_name: 'Pep Biel Serra', last_name: 'Biel', number: 10 })?.asset).toBe('a/2');
    expect(matchCard(cards, { display_name: 'Someone Else', last_name: 'Else' })).toBeNull();
    expect(nameKey('José Álvarez-Núñez')).toBe('jose alvarez nunez');
  });
});

import { originalUrl, parseNamedImages } from '../../src/sources/clubs/nwsl.js';
describe('NWSL club roster page (named images)', () => {
  const html = readFileSync(new URL('../../fixtures/clubs/nwsl-gotham-roster.html', import.meta.url), 'utf8');
  it('reads the original file behind each player-named image', () => {
    const imgs = parseNamedImages(html, 'https://www.gothamfc.com/roster');
    const howell = imgs.find((i) => i.name === 'Jaelin Howell');
    expect(howell?.url).toBe('https://cdn.sanity.io/images/8mpkhoms/production/e377db55de74b774eae26260badc83476628acb0-1000x1000.png');
    expect(imgs.find((i) => i.name === 'Esther González')?.url).toBe('https://cdn.sanity.io/images/8mpkhoms/production/abc-800x1200.png');
    expect(originalUrl('/_next/image?url=https%3A%2F%2Fcdn.sanity.io%2Fimages%2Fx%2Fy-1000x1000.png%3Frect%3D1%2C2%2C3%2C4%26w%3D800&w=640&q=75', 'https://www.gothamfc.com/roster')).toBe('https://cdn.sanity.io/images/x/y-1000x1000.png');
    expect(originalUrl('data:image/gif;base64,xx', 'https://a.b')).toBeNull();
  });

  it('reads every club layout seen on 2026-12-01', () => {
    expect(parseAlt('#5 Lalas Abubakar', 'a/b')).toEqual({ name: 'Lalas Abubakar', number: 5, asset: 'a/b' });
    expect(parseAlt('#7 - Pep Biel', 'a/b')).toEqual({ name: 'Pep Biel', number: 7, asset: 'a/b' });
    expect(parseAlt('Cabral Carter | 31', 'a/b')).toEqual({ name: 'Cabral Carter', number: 31, asset: 'a/b' });
    expect(parseAlt('Alexander Aravena - #28', 'a/b')).toEqual({ name: 'Alexander Aravena', number: 28, asset: 'a/b' });
    expect(parseAlt('Jean-Aniel Assi - #10', 'a/b')).toEqual({ name: 'Jean-Aniel Assi', number: 10, asset: 'a/b' });
    expect(parseAlt('Alejandro Bedoya', 'mls-phi/x')).toEqual({ name: 'Alejandro Bedoya', number: null, asset: 'mls-phi/x' });
    expect(parseAlt('Alejandro Bedoya', 'assets/logos')).toBeNull();
    // Encoded accents and a version segment in the asset path.
    expect(parseMlsRoster('<img alt="#22 &#xC1;lvaro" data-src="https://images.mlssoccer.com/image/private/t_k/f_png/v1774547100/mls-tor/j2d72smy0k6clrekucxf.png">'))
      .toEqual([{ name: 'Álvaro', number: 22, asset: 'mls-tor/j2d72smy0k6clrekucxf' }]);
    const count = (f: string) => parseMlsRoster(readFileSync(new URL(`../../fixtures/clubs/${f}`, import.meta.url), 'utf8'));
    expect(count('mls-dal-roster.html').length).toBeGreaterThanOrEqual(25);
    expect(count('mls-phi-roster.html').length).toBeGreaterThanOrEqual(25);
    expect(count('mls-por-roster.html').length).toBeGreaterThanOrEqual(25);
    // Chicago's flip cards: the front photo, never the "bio" back.
    const chi = count('mls-chi-roster.html');
    expect(chi.length).toBeGreaterThanOrEqual(25);
    expect(chi.find((c) => c.name === 'Chris Brady')?.asset).toMatch(/^https:\/\/images\.mlssoccer\.com\/image\/upload\/.+\/assets\/chi\//);
    expect(chi.some((c) => / bio$/.test(c.name))).toBe(false);
  });
});
