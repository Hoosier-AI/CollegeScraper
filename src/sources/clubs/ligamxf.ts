// Liga MX Femenil clubs' own squad pages (2026-12-08). Their women's sides play the NWSL - Liga MXF Summer Cup, so
// their players are in the headshot audit. Club pages only (Evan allowed club pages on 2026-11-30); the league's sites
// (ligamx.net, ligafemenil.mx) are never read. No page puts the name in the image's alt text, so each reader joins
// name and photo through the card. Pure parsers; tests/photos/ligamxf.test.ts.
//
// Monterrey (rayados.com) serves 230 x 300 photos: below 400 px, so pro-photos stores one only for a player left with
// no photo at all (Evan, 2026-12-08). Not read: Pachuca (tuzos.com.mx answers 403 to anything but a full browser:
// its bot protection is not worked around).
import { originalUrl, type NamedImage } from './nwsl.js';
import { fullUpload } from './schemaPeople.js';

type Reader = (html: string, base: string) => NamedImage[];

const text = (s: string) => s
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#8217;|&rsquo;/g, '’')
  .replace(/\s+/g, ' ').trim();

const PERSON = /^[\p{Lu}][\p{L}'’.-]*(?: [\p{L}'’.-]+){1,4}$/u;

function collect(pairs: Iterable<[string, string | undefined]>, base: string, clean: (u: string) => string = (u) => u): NamedImage[] {
  const out: NamedImage[] = [];
  const seen = new Set<string>();
  for (const [rawName, src] of pairs) {
    const name = text(rawName);
    if (!src || src.startsWith('data:') || !PERSON.test(name) || seen.has(name) || /avatar/i.test(src)) continue;
    const url = originalUrl(clean(src.replace(/&amp;/g, '&')), base);
    if (!url) continue;
    seen.add(name);
    out.push({ name, url });
  }
  return out;
}

/** Tigres (WordPress + Elementor): a card per player, the photo then headings (shirt number, first, last name). */
export const parseTigres: Reader = (html, base) => collect(
  html.split(/<div data-elementor-type="loop-item"/i).slice(1).flatMap((card): [string, string | undefined][] => {
    const img = /<img\b[^>]*\bsrc="([^"]+)"/i.exec(card)?.[1];
    if (!img) return [];
    const words = [...card.matchAll(/class="elementor-heading-title[^"]*">([\s\S]*?)<\//gi)].map((m) => text(m[1]!)).filter((t) => t && !/^\d{1,2}$/.test(t));
    return [[words.slice(0, 2).join(' '), img]];
  }),
  base,
  fullUpload,
);

/** Club América (Next.js): the squad is in the page's own __NEXT_DATA__ JSON, `{ player: { name, image: { url } } }`. */
export const parseAmerica: Reader = (html, base) => {
  const raw = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!raw) return [];
  const pairs: [string, string | undefined][] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, any>;
    if (o.player && typeof o.player.name === 'string' && typeof o.player.image?.url === 'string') pairs.push([o.player.name, o.player.image.url]);
    Object.values(o).forEach(walk);
  };
  try { walk(JSON.parse(raw)); } catch { return []; }
  return collect(pairs, base);
};

/** Xolos (Blazor): each card link carries `aria-label="Ver perfil de <name>"` and the photo inside it. The photo
 *  address is signed for six hours, so it is fetched in the same run that reads the page. */
export const parseXolos: Reader = (html, base) => collect(
  [...html.matchAll(/<a\b[^>]*aria-label="Ver perfil de ([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m): [string, string | undefined] => [m[1]!, /<img\b[^>]*\bsrc="([^"]+)"/i.exec(m[2]!)?.[1]]),
  base,
);

/** Chivas Femenil: the photo is the card's CSS background (`/jugadores/list/<id>.jpg`, 295 px); the same file's
 *  `/jugadores/detalle/<id>.png` is the 512 px cut. The name is the card's `h4.name`. */
export const parseChivas: Reader = (html, base) => collect(
  [...html.matchAll(/background-image:\s*url\(([^)]+)\)[\s\S]{0,600}?<h4 class="name">([\s\S]*?)<\/h4>/gi)]
    .map((m): [string, string | undefined] => [m[2]!, m[1]!.replace(/['"]/g, '')]),
  base,
  (u) => u.replace(/\/jugadores\/list\/(\d+)\.jpg/i, '/jugadores/detalle/$1.png'),
);

/** Rayadas (Monterrey): the photo link and the name link both point at `/plantel/detalle_femenil/<id>`; join on it. */
export const parseRayados: Reader = (html, base) => {
  const photos = new Map<string, string>();
  for (const m of html.matchAll(/detalle_femenil\/(\d+)"[^>]*class="img[^"]*"[^>]*>\s*<img\b[^>]*\bsrc="([^"]+)"/gi)) if (!photos.has(m[1]!)) photos.set(m[1]!, m[2]!);
  return collect([...html.matchAll(/<a href="[^"]*detalle_femenil\/(\d+)">([^<]+)<\/a>/gi)].map((m): [string, string | undefined] => [m[2]!, photos.get(m[1]!)]), base);
};

/** Squad page and reader per provider team id (pro_teams.id), on each club's own domain. */
export const LIGAMXF_SITES: Record<number, { url: string; read: Reader }> = {
  14884: { url: 'https://www.tigres.com.mx/es/tigres-femenil/plantel/', read: parseTigres },
  14868: { url: 'https://www.clubamerica.com.mx/plantilla-femenil', read: parseAmerica },
  14872: { url: 'https://www.xolos.com.mx/equipos/femenil/jugadores', read: parseXolos },
  14876: { url: 'https://www.chivasfemenil.mx/es/jugadoras/lista', read: parseChivas },
  14879: { url: 'https://www.rayados.com/es/plantel/femenil', read: parseRayados },
};
