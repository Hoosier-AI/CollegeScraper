import { describe, expect, it } from 'vitest';
import { SE_API_SITES, parseSecRosterJson, secRosterApiUrl } from '../../src/sources/clubs/usl.js';
import { PERSON_SITES, fullUpload, parsePersonCards } from '../../src/sources/clubs/schemaPeople.js';
import { hasClubPage } from '../../src/jobs/pro/photos.js';

const rec = (title: string, file: string | null, w = 1000, h = 1000) => ({
  title: { rendered: title },
  _embedded: file ? { 'wp:featuredmedia': [{ source_url: `https://www.forwardmadisonfc.com/wp-content/uploads/sites/44/${file}`, media_details: { width: w, height: h } }] } : undefined,
});

describe("club site roster records (Forward Madison's sec_roster)", () => {
  const base = 'https://www.forwardmadisonfc.com';
  it('reads square headshots by name and cleans "#7" and ALL CAPS titles', () => {
    const out = parseSecRosterJson([
      rec('Nico Brown', '2025/03/Brown-Nico-Home.png'),
      rec('PATRICK NYARKO', '2026/03/OG3A8639-1.jpg', 1519, 1519),
      rec('#18 CLAUDEL N&#8217;GOUBOU', '2026/03/Ngoubou-Home.jpg'),
    ], base);
    expect(out).toEqual([
      { name: 'Nico Brown', url: `${base}/wp-content/uploads/sites/44/2025/03/Brown-Nico-Home.png?w=1200` },
      { name: 'Patrick Nyarko', url: `${base}/wp-content/uploads/sites/44/2026/03/OG3A8639-1.jpg?w=1200` },
      { name: 'Claudel N’Goubou', url: `${base}/wp-content/uploads/sites/44/2026/03/Ngoubou-Home.jpg?w=1200` },
    ]);
  });
  it('never uses signing graphics, wide or tall pictures, or a record without a picture', () => {
    expect(parseSecRosterJson([
      rec('#7 Joshua Bolma', '2026/04/2026-SIGNED_HALO_BOLMA_JOSHUA-16_9.png', 1600, 900),
      rec('Tyler Trimnal', '2026/03/260000-SIGNED_HALO_ROMANSHYN_KEITH-1x1.png'),
      rec('Kevin Carmichael', '2026/02/Artboard_2-2.png'),
      rec('Mark Segbers', '2026/01/action.jpg', 1200, 1500),
      rec('Dean Boltz', null),
    ], base)).toEqual([]);
    expect(parseSecRosterJson({ code: 'rest_no_route' }, base)).toEqual([]);
  });
  it('asks the club site for its records with the pictures embedded', () => {
    expect(secRosterApiUrl(SE_API_SITES[9025]!)).toBe('https://www.forwardmadisonfc.com/wp-json/wp/v2/sec_roster?per_page=100&_embed=wp:featuredmedia');
  });
});

describe('schema.org Person cards (Denver Summit FC)', () => {
  const card = (first: string, last: string, src: string) => `<a class="roster__card" itemscope itemtype="https://schema.org/Person">
    <span class="roster__card-image"><img src="${src}" alt="Denver_Summit_FC_${last}_2026" width="1000" height="1623" itemprop="image"></span>
    <div class="player-squad__hover-number">1</div>
    <h2 class="roster__card-name"><span itemprop="givenName">${first}</span> <span itemprop="familyName">${last}</span></h2></a>`;
  it('takes the name from the card and the full upload behind the resized copy', () => {
    const html = card('Abby', 'Smith', 'https://www.denversummitfc.com/app/uploads/2025/12/14-kit-smith-A-v2-e1771873075126-493x800.png')
      + card('Megan', 'Reid', 'https://www.denversummitfc.com/app/uploads/2025/12/14-kit-reid-A-v2.png');
    expect(parsePersonCards(html, PERSON_SITES[27378]!)).toEqual([
      { name: 'Abby Smith', url: 'https://www.denversummitfc.com/app/uploads/2025/12/14-kit-smith-A-v2-e1771873075126.png' },
      { name: 'Megan Reid', url: 'https://www.denversummitfc.com/app/uploads/2025/12/14-kit-reid-A-v2.png' },
    ]);
  });
  it('keeps a file name that only looks like a size elsewhere', () => {
    expect(fullUpload('https://x.com/a/2025-1080x1080-final.png')).toBe('https://x.com/a/2025-1080x1080-final.png');
    expect(fullUpload('https://x.com/a/photo-300x300.jpg?v=2')).toBe('https://x.com/a/photo.jpg?v=2');
  });
  it('counts as a club page for the photo job', () => {
    expect(hasClubPage(27378)).toBe(true);
    expect(hasClubPage(9025)).toBe(true);
    expect(hasClubPage(27251)).toBe(true);
  });
});
