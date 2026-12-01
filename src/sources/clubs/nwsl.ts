// NWSL club roster pages (2026-12): no shared platform, but four clubs' pages carry one `<img alt="First Last">` per
// player with the photo behind it (Gotham, Chicago Stars, Racing Louisville, Bay FC). The others render their roster
// with scripts or a league widget and are not read. A Next.js `/_next/image?url=` wrapper is unwrapped and a Sanity
// crop/resize query dropped, so the file is the original. Pure parser; tests/photos/mlsRoster.test.ts.

/** Club roster page per provider team id (pro_teams.id). */
export const NWSL_SITES: Record<number, string> = {
  3003: 'https://www.gothamfc.com/roster', 2997: 'https://www.chicagostars.com/roster', 16488: 'https://www.racingloufc.com/roster', 22943: 'https://www.bayfc.com/roster',
};

export interface NamedImage { name: string; url: string }

/** The original file behind a page's image address. */
export function originalUrl(src: string, base: string): string | null {
  let u = src.replace(/&amp;/g, '&').trim();
  try {
    if (u.startsWith('/_next/image')) { const q = new URL(u, base).searchParams.get('url'); if (!q) return null; u = q; }
    const url = new URL(u, base);
    if (url.hostname === 'cdn.sanity.io') url.search = '';
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.toString();
  } catch { return null; }
}

/** Every image whose alt text is a person's name ("Jaelin Howell", "Esther González"), with its original file. */
export function parseNamedImages(html: string, base: string): NamedImage[] {
  const out: NamedImage[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1]!;
    const alt = /\balt="([^"]*)"/i.exec(attrs)?.[1]?.replace(/&amp;/g, '&').trim() ?? '';
    if (!/^[A-ZÀ-Ý][\p{L}'.-]+(?: [\p{L}'.-]+){1,3}$/u.test(alt)) continue;
    const src = /\bsrc="([^"]+)"/i.exec(attrs)?.[1] ?? /\bsrcset="([^"\s,]+)/i.exec(attrs)?.[1] ?? /\bdata-src="([^"]+)"/i.exec(attrs)?.[1];
    if (!src || src.startsWith('data:')) continue;
    const url = originalUrl(src, base);
    if (!url || seen.has(`${alt}|${url}`)) continue;
    seen.add(`${alt}|${url}`);
    out.push({ name: alt, url });
  }
  return out;
}
