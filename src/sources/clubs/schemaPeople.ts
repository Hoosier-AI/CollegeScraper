// Club roster pages that mark each player up as a schema.org Person (2026-12-08; club pages allowed by Evan on
// 2026-11-30, league sites never): a card `itemtype="https://schema.org/Person"` with `itemprop="givenName"`,
// `itemprop="familyName"` and `itemprop="image"`. The image alt is a file label ("Denver_Summit_FC_Smith_2026"),
// so the name comes from the card. WordPress serves a resized copy (`…-493x800.png`); the upload without the size
// suffix is the full picture. Pure parser; tests/photos/schemaPeople.test.ts.
import { originalUrl, type NamedImage } from './nwsl.js';

/** Roster page per provider team id (pro_teams.id), on the club's own domain. */
export const PERSON_SITES: Record<number, string> = {
  27378: 'https://www.denversummitfc.com/roster/', // NWSL, Denver Summit FC (first season 2026)
};

const text = (s: string | undefined) => (s ?? '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, '’').replace(/&#039;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** The full upload behind a WordPress resized copy: `name-493x800.png` -> `name.png`. */
export const fullUpload = (url: string): string => url.replace(/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp))(\?.*)?$/i, '$1$2');

export function parsePersonCards(html: string, base: string): NamedImage[] {
  const out: NamedImage[] = [];
  const seen = new Set<string>();
  const starts = [...html.matchAll(/itemtype="https?:\/\/schema\.org\/Person"/gi)].map((m) => m.index!);
  starts.forEach((start, i) => {
    const card = html.slice(start, starts[i + 1] ?? start + 6000);
    const given = text(/itemprop="givenName"[^>]*>([\s\S]*?)<\//i.exec(card)?.[1]);
    const family = text(/itemprop="familyName"[^>]*>([\s\S]*?)<\//i.exec(card)?.[1]);
    const name = `${given} ${family}`.trim();
    const img = /<img\b[^>]*itemprop="image"[^>]*>|<img\b[^>]*>/i.exec(card)?.[0];
    const src = img && (/\bsrc="([^"]+)"/i.exec(img)?.[1] ?? /\bdata-src="([^"]+)"/i.exec(img)?.[1]);
    if (!given || !family || !src || src.startsWith('data:')) return;
    const url = originalUrl(fullUpload(src), base);
    if (!url || seen.has(name)) return;
    seen.add(name);
    out.push({ name, url });
  });
  return out;
}
