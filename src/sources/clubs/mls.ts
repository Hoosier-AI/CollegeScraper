// MLS club roster pages (2026-12; Evan allowed reading club pages for headshots on 2026-11-30). Most clubs' sites
// share one platform: /roster/ lists one card per player, `<img alt="#7 - Name" data-src="https://images.mlssoccer.com/
// image/private/<transform>/f_png/mls-<club>/<asset>.png">`, with the player's photo behind named transforms; the
// 1000 px square (`t_editorial_squared_6_desktop_3x`) is what we take and crop around the face. A few clubs render
// their roster through the league's stats widget instead (no cards in the HTML): those are not read. Pure parser;
// tests/photos/mlsRoster.test.ts.

/** Club site per provider team id (pro_teams.id). Clubs whose roster is a widget (Sounders, Minnesota, RSL, San Diego,
 *  San Jose, Whitecaps, New England, Sporting KC) are left out on purpose; CF Montréal, Inter Miami and the Red Bulls
 *  answer 404 on /roster/ and are left out until their page is known. */
export const MLS_SITES: Record<number, string> = {
  1608: 'www.atlutd.com', 16489: 'www.austinfc.com', 18310: 'www.charlottefootballclub.com', 1607: 'www.chicagofirefc.com',
  2242: 'www.fccincinnati.com', 1610: 'www.coloradorapids.com', 1613: 'www.columbuscrew.com', 1615: 'www.dcunited.com',
  1597: 'www.fcdallas.com', 1600: 'www.houstondynamofc.com', 1616: 'www.lafc.com', 1605: 'www.lagalaxy.com',
  9569: 'www.nashvillesc.com', 1604: 'www.newyorkcityfc.com', 1598: 'www.orlandocitysc.com', 1599: 'www.philadelphiaunion.com',
  1617: 'www.timbers.com', 20787: 'www.stlcitysc.com', 1601: 'www.torontofc.ca',
};
export const rosterUrl = (host: string) => `https://${host}/roster/`;

export interface RosterCard { name: string; number: number | null; asset: string }

const SQUARE = 't_editorial_squared_6_desktop_3x';
/** The player's photo as a 1000 px square (the platform's own transform of the same asset). */
export const squareUrl = (asset: string) => `https://images.mlssoccer.com/image/private/${SQUARE}/f_png/${asset}.png`;

/** Every player card on a roster page. */
export function parseMlsRoster(html: string): RosterCard[] {
  const out: RosterCard[] = [];
  const seen = new Set<string>();
  const re = /<img[^>]*\balt="#?(\d+)?\s*-?\s*([^"]+?)"[^>]*\b(?:data-src|src)="https:\/\/images\.mlssoccer\.com\/image\/private\/[^/"]+\/f_(?:png|auto|jpg)\/([a-z0-9-]+\/[a-z0-9]+)(?:\.[a-z]+)?"/gi;
  for (const m of html.matchAll(re)) {
    const name = m[2]!.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const asset = m[3]!;
    // Only roster cards: a number before the name, or an alt that is just a name (no article titles, which have no number).
    if (!m[1] || !name || seen.has(asset)) continue;
    seen.add(asset);
    out.push({ name, number: Number(m[1]), asset });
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
