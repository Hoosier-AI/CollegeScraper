// USL club roster pages (2026-12-07; Evan allowed reading club pages for headshots on 2026-11-30). The USL
// Championship, League One and Super League clubs run their sites on one platform (SportsEngine's WordPress
// network), each on the club's own domain (sacrepublicfc.com, loucity.com, ...); the league's own sites stay off
// limits and are never read. A roster page lists each player either as `<img src=".../wp-content/uploads/...?w=1024"
// alt="First Last">` or as a card (`nbcsn-card`) whose title is "#2<br>Chris Tiao" with the photo beside it. Every
// page also carries the network menu's club crests (`?w=25&h=25&crop=1`, alt = a club's name): those are dropped.
// A club that runs men's and women's sides on one domain has a page per side (`/roster/type/<side>/`).
//
// Not read (2026-12-07): Loudoun United (roster graphics with no names), New Mexico United (photos without names;
// nmunited.com lapsed to a domain seller by 2026-12-08), AV Alta (roster holds one placeholder entry), Corpus
// Christi (no club page found), FC Naples (empty roster, re-checked 2026-12-08), Spokane Zephyr and other sides not
// in the provider's tables. Added 2026-12-08: Athletic Club Boise (page now up) and Forward Madison, whose page
// shows photos without names but whose site's own roster records (WordPress REST, `sec_roster`) carry both: see
// SE_API_SITES and parseSecRosterJson. MLS Next Pro's Chattanooga FC hosts its own
// roster on the MLS clubs' platform with bare-name alt text, read as named images. Pure parser;
// tests/photos/uslRoster.test.ts.
import { originalUrl, nameFromAlt, type NamedImage } from './nwsl.js';

const se = (domain: string, path = '/roster/') => `https://www.${domain}${path}`;

/** Roster page per provider team id (pro_teams.id), on the club's own domain. */
export const USL_SITES: Record<number, string> = {
  // USL Championship
  3989: se('bhmlegion.com'), 3990: se('charlestonbattery.com'), 3992: se('switchbacksfc.com'), 3993: se('eplocomotivefc.com'),
  3995: se('hartfordathletic.com'), 3996: se('indyeleven.com'), 3998: se('lasvegaslightsfc.com'), 4000: se('loucity.com'),
  4007: se('orangecountysoccer.com'), 4009: se('phxrisingfc.com'), 4010: se('riverhounds.com'), 4015: se('sacrepublicfc.com'),
  4017: se('sanantoniofc.com'), 4021: se('rowdiessoccer.com'), 4022: se('fctulsa.com'), 9030: se('miamifc.com'),
  9043: se('detcityfc.com'), 10874: se('oaklandrootssc.com'), 18375: se('montereybayfc.com'), 20808: se('lexsporting.com', '/roster/type/mens-roster/'),
  22855: se('rhodeislandfc.com'), 25959: se('sportingjax.com', '/roster/type/mens-roster/'), 27252: se('brooklynfootballclub.com', '/roster/type/men/'),
  // USL League One
  3991: se('charlotteindependence.com'), 4024: se('richmondkickers.com'), 4108: se('tormentafc.com'), 9016: se('chattanoogaredwolves-sc.com'),
  9026: se('greenvilletriumph.com'), 9033: se('nycosmos.com', '/club-roster/'), 10283: se('unionomaha.com'), 16679: se('fortwaynefc.com'),
  18905: se('oneknoxsc.com'), 21289: se('sarasotaparadise.us'), 22785: se('uslspokane.com'), 25486: se('heartsofpine.com'), 25488: se('westchestersc.com'),
  27251: se('acboise.com'),
  // USL Super League
  24657: se('brooklynfootballclub.com', '/roster/type/women/'), 24658: se('carolinaascent.com'), 24659: se('dcpowerfootballclub.com'),
  24660: se('dallastrinityfc.com'), 24661: se('ftlutd.com'), 24663: se('tampabaysunfc.com'), 24664: se('lexsporting.com', '/roster/type/womens-roster/'),
  25855: se('sportingjax.com', '/roster/type/womens-roster/'),
};

/** Clubs read through their own site's roster records (`/wp-json/wp/v2/sec_roster`, the same SportsEngine site as
 *  the roster page) because the page itself has no names. Origin per provider team id. */
export const SE_API_SITES: Record<number, string> = {
  9025: 'https://www.forwardmadisonfc.com', // USL League One
};

/** The club site's roster records with each one's featured image. */
export const secRosterApiUrl = (origin: string): string => `${origin}/wp-json/wp/v2/sec_roster?per_page=100&_embed=wp:featuredmedia`;

const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase()) : s);

/**
 * Players with a photo from a club site's roster records. Only a square-ish picture counts (within 15% of 1:1): the
 * 16:9 and 4:5 signing graphics many clubs attach carry text and are sometimes filed under the wrong player
 * (Forward Madison, 2026-12-08), so they are never used. "#7 Joshua Bolma" and "MIKE STOUT" become plain names.
 */
export function parseSecRosterJson(records: unknown, base: string): NamedImage[] {
  if (!Array.isArray(records)) return [];
  const out: NamedImage[] = [];
  const seen = new Set<string>();
  for (const r of records as any[]) {
    const media = r?._embedded?.['wp:featuredmedia']?.[0];
    const src: string | undefined = media?.source_url;
    const w = Number(media?.media_details?.width), h = Number(media?.media_details?.height);
    if (!src || !w || !h || Math.abs(w / h - 1) > 0.15) continue;
    if (/signed|signing|artboard|16[_x-]9|4[_x-]5/i.test(src)) continue;
    const name = titleCase(decode(String(r?.title?.rendered ?? '')).replace(/<[^>]+>/g, '').replace(/^#\s*\d{1,2}\s+/, '').replace(/\s+/g, ' ').trim());
    if (!PERSON.test(name)) continue;
    const url = wpPhotoUrl(src, base);
    if (!url || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, url });
  }
  return out;
}

/** Other lower-league clubs whose own roster page names each photo in its alt text (read with parseNamedImages). */
export const NAMED_SITES: Record<number, string> = {
  9073: 'https://www.chattanoogafc.com/roster/', // MLS Next Pro
};

/** The upload behind a WordPress (Photon) render at a size good for a headshot: `w=1200` (never enlarged), no crop. */
export function wpPhotoUrl(src: string, base: string): string | null {
  const u = originalUrl(src, base);
  if (!u) return null;
  try {
    const url = new URL(u);
    if (!/\/wp-content\/uploads\//.test(url.pathname)) return u;
    for (const k of ['resize', 'h', 'crop', 'fit']) url.searchParams.delete(k);
    url.searchParams.set('w', '1200');
    return url.toString();
  } catch { return null; }
}

const decode = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const PERSON = /^[A-ZÀ-Ý][\p{L}'’.-]*(?: [\p{L}'’.-]+){1,4}$/u;

/** Every player photo on a SportsEngine club roster page, by name. */
export function parseSportsEngineRoster(html: string, base: string): NamedImage[] {
  const out: NamedImage[] = [];
  const seen = new Set<string>();
  const push = (rawName: string, src: string | undefined) => {
    const name = nameFromAlt(decode(rawName).replace(/\s+/g, ' ').trim());
    if (!src || src.startsWith('data:') || !PERSON.test(name) || /\b(?:A?FC|SC)$/.test(name)) return;
    // The network menu's crests and other thumbnails.
    if (/[?&]crop=1\b/.test(src) || /[?&]w=(\d{1,2})\b/.test(src) || /\/plugins\/|\/themes\//.test(src)) return;
    const url = wpPhotoUrl(src.replace(/&amp;/g, '&'), base);
    if (!url || seen.has(`${name}|${url}`)) return;
    seen.add(`${name}|${url}`);
    out.push({ name, url });
  };
  // Cards: the photo, then the title "#2<br>Chris Tiao" (the image's alt is a placeholder).
  for (const m of html.matchAll(/<img\b[^>]*class="nbcsn-card__image"[^>]*>[\s\S]{0,800}?class="nbcsn-card__title[^"]*">([\s\S]*?)<\/h\d>/gi)) {
    const src = /\bsrc="([^"]+)"/i.exec(m[0])?.[1];
    const title = m[1]!.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').split('\n').map((t) => t.replace(/^#?\d{1,2}\s*$/, '').trim()).filter(Boolean).join(' ');
    push(title, src);
  }
  // Named images: alt is the player.
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1]!;
    if (/nbcsn-card__image|class="[^"]*logo/i.test(attrs)) continue;
    const alt = /\balt="([^"]*)"/i.exec(attrs)?.[1];
    if (!alt) continue;
    push(alt, /\bsrc="([^"]+)"/i.exec(attrs)?.[1] ?? /\bdata-src="([^"]+)"/i.exec(attrs)?.[1]);
  }
  return out;
}
