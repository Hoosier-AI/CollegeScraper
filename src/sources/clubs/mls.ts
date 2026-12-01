// MLS club roster pages (2026-12; Evan allowed reading club pages for headshots on 2026-11-30). Most clubs' sites
// share one platform: /roster/ lists one card per player, `<img alt="#7 - Name" data-src="https://images.mlssoccer.com/
// image/private/<transform>/f_png/mls-<club>/<asset>.png">`, with the player's photo behind named transforms; the
// 1000 px square (`t_editorial_squared_6_desktop_3x`) is what we take and crop around the face. A few clubs render
// their roster through the league's stats widget instead (no cards in the HTML): those are not read. Pure parser;
// tests/photos/mlsRoster.test.ts.

/** Roster page per provider team id (pro_teams.id). Clubs whose roster is a widget (Sounders, Minnesota, RSL, San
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
};
export const rosterUrl = (site: string) => site;

/** `asset` is the platform's image id (squareUrl makes the address), or a whole address for a card that is its own file. */
export interface RosterCard { name: string; number: number | null; asset: string }

const SQUARE = 't_editorial_squared_6_desktop_3x';
/** The player's photo as a 1000 px square (the platform's own transform of the same asset). */
export const squareUrl = (asset: string) => `https://images.mlssoccer.com/image/private/${SQUARE}/f_png/${asset}.png`;

/** Every player card on a roster page: `alt="#7 - Name"` (most clubs) or `alt="Name | #7"` (the Red Bulls), with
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
  const re = /<img[^>]*\balt="([^"]+)"[^>]*\b(?:data-src|src)="https:\/\/images\.mlssoccer\.com\/image\/private\/[^/"]+\/f_(?:png|auto|jpg|jpeg|webp)\/([a-z0-9-]+\/[a-z0-9]+)(?:\.[a-z]+)?"/gi;
  for (const m of html.matchAll(re)) {
    const alt = m[1]!.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const asset = m[2]!;
    const a = /^#(\d+)\s*-\s*(.+)$/.exec(alt) ?? (() => { const b = /^(.+?)\s*\|\s*#(\d+)$/.exec(alt); return b ? [b[0], b[2], b[1]] : null; })();
    if (!a || seen.has(asset)) continue;
    const name = String(a[2]).trim();
    if (!name) continue;
    seen.add(asset);
    out.push({ name, number: Number(a[1]), asset });
  }
  return out;
}

/** Names as they compare: lower case, no accents, no punctuation, single spaces. */
export const nameKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The card for a squad player: the whole name, else the last name with the same shirt number, else a unique last name. */
export function matchCard(cards: RosterCard[], player: { display_name: string; first_name?: string | null; last_name?: string | null; number?: number | null }): RosterCard | null {
  const full = nameKey(player.display_name);
  const exact = cards.find((c) => nameKey(c.name) === full);
  if (exact) return exact;
  const last = nameKey(player.last_name ?? player.display_name.split(' ').slice(-1)[0] ?? '');
  if (!last) return null;
  const byLast = cards.filter((c) => nameKey(c.name).split(' ').slice(-1)[0] === last || nameKey(c.name).endsWith(` ${last}`));
  if (player.number != null) { const n = byLast.find((c) => c.number === player.number); if (n) return n; }
  return byLast.length === 1 ? byLast[0]! : null;
}
