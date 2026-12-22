// MLS club roster pages (2026-12; Evan allowed reading club pages for headshots on 2026-11-30). Most clubs' sites
// share one platform: /roster/ lists one card per player, `<img alt="#7 - Name" data-src="https://images.mlssoccer.com/
// image/private/<transform>/f_png/mls-<club>/<asset>.png">`, with the player's photo behind named transforms; the
// 1000 px square (`t_editorial_squared_6_desktop_3x`) is what we take and crop around the face. A few clubs render
// their roster through the league's stats widget instead (no cards in the HTML): those are not read. Pure parser;
// tests/photos/mlsRoster.test.ts.

import { nameWords, sameName } from './matchName.js';

/** Roster page per provider team id (pro_teams.id), on the club's own site. Clubs whose roster is a widget (Sounders, Minnesota, RSL, San
 *  Diego, San Jose, Whitecaps, New England, Sporting KC) are left out on purpose; CF Montréal's page carries no cards
 *  either (2026-12-01). Inter Miami and the Red Bulls list theirs under /club/roster. */
export const MLS_SITES: Record<number, string> = {
  1608: 'https://www.atlutd.com/roster/', 16489: 'https://www.austinfc.com/roster/', 18310: 'https://www.charlottefootballclub.com/roster/', 1607: 'https://www.chicagofirefc.com/roster/',
  2242: 'https://www.fccincinnati.com/roster/', 1610: 'https://www.coloradorapids.com/roster/', 1613: 'https://www.columbuscrew.com/roster/', 1615: 'https://www.dcunited.com/roster/',
  1597: 'https://www.fcdallas.com/roster/', 1600: 'https://www.houstondynamofc.com/roster/', 1616: 'https://www.lafc.com/roster/', 1605: 'https://www.lagalaxy.com/roster/',
  9569: 'https://www.nashvillesc.com/roster/', 1604: 'https://www.newyorkcityfc.com/roster/', 1598: 'https://www.orlandocitysc.com/roster/', 1599: 'https://www.philadelphiaunion.com/roster/',
  1617: 'https://www.timbers.com/roster/', 20787: 'https://www.stlcitysc.com/roster/', 1601: 'https://www.torontofc.ca/roster/',
  9568: 'https://www.intermiamicf.com/club/roster', 1602: 'https://www.newyorkredbulls.com/club/roster',
  // CF Montréal: no cards, but its own "player card" images named by surname (assets/mtl/Players_Cards/<Surname>_00_<id>.png, the front).
  1614: 'https://www.cfmontreal.com/club/joueurs',
  // MLS Next Pro sides whose roster is a section of the parent club's own site (2026-12-07). Left out: the sections
  // that render the league's roster widget (no cards: Red Bulls II, Real Monarchs, Orlando City B, Chicago Fire II,
  // Inter Miami II, North Texas, LAFC2, Houston, NYCFC II, Crew 2, St. Louis 2, Tacoma, Toronto II, New England II,
  // Ventura County) and Earthquakes II, whose roster link goes to the league's site.
  3986: 'https://www.atlutd.com/2/roster/', 3988: 'https://www.philadelphiaunion.com/unionii/roster/', 4011: 'https://www.timbers.com/t2/roster/index',
  4019: 'https://www.sportingkc.com/skcii/roster/{year}/index', 4028: 'https://www.whitecapsfc.com/wfc2/roster/', 4102: 'https://www.coloradorapids.com/rapids2/roster/',
  18812: 'https://www.fccincinnati.com/fccincinnati2/roster/', 18814: 'https://www.mnufc.com/mnufc2/roster/players/', 21138: 'https://www.austinfc.com/austinfcii/roster/',
  21139: 'https://www.charlottefootballclub.com/clfc/roster/',
  // NWSL sides that share an MLS club's site and its card layout.
  2998: 'https://www.houstondynamofc.com/houstondash/roster/', 3000: 'https://www.orlandocitysc.com/pride/roster/', 3004: 'https://www.rsl.com/utahroyals/roster/',
};
/** The page to read: `{year}` (a roster page per season) is this calendar year. */
export const rosterUrl = (site: string, now = new Date()) => site.replace('{year}', String(now.getUTCFullYear()));

/** `asset` is the platform's image id (squareUrl makes the address), or a whole address for a card that is its own file. */
export interface RosterCard { name: string; number: number | null; asset: string }

const SQUARE = 't_editorial_squared_6_desktop_3x';
/** The player's photo as a 1000 px square (the platform's own transform of the same asset). */
export const squareUrl = (asset: string) => `https://images.mlssoccer.com/image/private/${SQUARE}/f_png/${asset}.png`;

/** `&#xC1;lvaro` → `Álvaro`, `&amp;` → `&` (alt text arrives HTML-encoded). */
const decodeEntities = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/** A card's alt text in any of the clubs' forms: `#7 - Name`, `#7 Name`, `Name | #7`, `Name | 7`, `Name - #7`, or the bare name
 *  (Philadelphia) when the photo sits in the club's own player folder (`mls-phi/...`), never a sponsor or crest. */
export function parseAlt(alt: string, asset: string): RosterCard | null {
  const lead = /^#(\d+)\s*(?:-\s*)?(.+)$/.exec(alt);
  if (lead) return { name: lead[2]!.trim(), number: Number(lead[1]), asset };
  const tail = /^(.+?)\s*[|-]\s*#?(\d+)$/.exec(alt);
  if (tail) return { name: tail[1]!.trim(), number: Number(tail[2]), asset };
  if (/^mls-[a-z]+\//.test(asset) && /^[\p{L}][\p{L}'’. -]{1,40}$/u.test(alt)) return { name: alt, number: null, asset };
  return null;
}

/** Every player card on a roster page: `alt="#7 - Name"` or `alt="#7 Name"` (most clubs) or `alt="Name | #7"` (the Red Bulls), with
 *  the photo asset behind any of the platform's named transforms. */
export function parseMlsRoster(html: string): RosterCard[] {
  const out: RosterCard[] = [];
  const seen = new Set<string>();
  // CF Montréal's cards: the surname is in the file name and the alt text is wrong on every one ("Breza front").
  for (const m of html.matchAll(/(https:\/\/images\.mlssoccer\.com\/image\/upload\/v\d+\/assets\/mtl\/Players_Cards\/([A-Za-z-]+)_00_[a-z0-9]+\.png)/g)) {
    if (seen.has(m[1]!)) continue;
    seen.add(m[1]!);
    out.push({ name: m[2]!.replace(/-/g, ' '), number: null, asset: m[1]! });
  }
  // Chicago's flip cards: the front photo comes first (`src` then `alt`, the back's alt ends in " bio").
  for (const m of html.matchAll(/<img\s+src="(https:\/\/images\.mlssoccer\.com\/image\/upload\/v\d+\/assets\/[a-z]+\/[^"]+\.(?:jpg|jpeg|png))"\s+alt="([^"]+)"/gi)) {
    const name = decodeEntities(m[2]!).replace(/\s+/g, ' ').trim();
    if (seen.has(m[1]!) || / bio$/i.test(name) || !/^[\p{L}][\p{L}'’. -]{1,40}$/u.test(name)) continue;
    seen.add(m[1]!);
    out.push({ name, number: null, asset: m[1]! });
  }
  // The asset may carry a version segment (`/f_png/v1774547100/mls-tor/<id>.png`).
  const re = /<img[^>]*\balt="([^"]+)"[^>]*\b(?:data-src|src)="https:\/\/images\.mlssoccer\.com\/image\/private\/[^/"]+\/f_(?:png|auto|jpg|jpeg|webp)\/(?:v\d+\/)?([a-z0-9-]+\/[a-z0-9]+)(?:\.[a-z]+)?"/gi;
  for (const m of html.matchAll(re)) {
    const alt = decodeEntities(m[1]!).replace(/\s+/g, ' ').trim();
    const asset = m[2]!;
    if (seen.has(asset)) continue;
    const card = parseAlt(alt, asset);
    if (!card) continue;
    seen.add(asset);
    out.push(card);
  }
  return out;
}

/** Names as they compare: lower case, no accents, no punctuation, single spaces. */
export const nameKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The card for a squad player: the whole name, else the one card whose name is theirs in another form (matchName.ts),
 *  the shirt number deciding between two. A surname that belongs to someone with another first name is never a match. */
export function matchCard(all: RosterCard[], player: { display_name: string; first_name?: string | null; last_name?: string | null; number?: number | null }): RosterCard | null {
  // One picture under several names is the page's "no photo yet" image, nobody's face.
  const names = new Map<string, Set<string>>();
  for (const c of all) names.set(c.asset, (names.get(c.asset) ?? new Set()).add(nameKey(c.name)));
  const cards = all.filter((c) => names.get(c.asset)!.size === 1);
  const full = nameKey(player.display_name);
  const exact = cards.find((c) => nameKey(c.name) === full);
  if (exact) return exact;
  const like = cards.filter((c) => sameName(c.name, player));
  if (player.number != null) {
    const n = like.find((c) => c.number === player.number);
    if (n) return n;
    // The same surname on the same shirt is the same player whatever they are called ("Gage Guerra #88" / Andrew).
    const last = nameWords(player.last_name ?? player.display_name).at(-1);
    const shirt = cards.filter((c) => c.number === player.number && nameWords(c.name).at(-1) === last);
    if (last && shirt.length === 1) return shirt[0]!;
  }
  // A page may show one player in several pictures: the first is theirs, as long as every match is the same name.
  return new Set(like.map((c) => nameKey(c.name))).size === 1 ? like[0]! : null;
}

/** CF Montréal's player cards carry a printed frame (about 3% of each side, a little more at the top): cut it
 *  before the face crop so the headshot is the photo alone. Other images pass through unchanged. */
export async function trimCardFrame(url: string, bytes: Buffer): Promise<Buffer> {
  if (!/\/Players_Cards\//.test(url)) return bytes;
  const sharp = (await import('sharp')).default;
  const img = sharp(bytes, { limitInputPixels: 40_000_000 });
  const { width: w = 0, height: h = 0 } = await img.metadata();
  if (!w || !h) return bytes;
  const left = Math.round(w * 0.035), top = Math.round(h * 0.03);
  return img.extract({ left, top, width: w - 2 * left, height: h - top - Math.round(h * 0.02) }).png().toBuffer();
}
