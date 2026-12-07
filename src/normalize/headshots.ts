// Player photo URLs as the school sites publish them: some are placeholders, some are mangled, and PrestoSports'
// cannot be shown from another site at all. One cleaner at write time and one check at render time.

const PLACEHOLDER = /spacer\.gif|default[-_]?headshot|no[-_]?photo|silhouette|\/images\/setup\/|\/images\/logos\/|\.gif(\?|$)/i;

/** The URL to store, or null for placeholders and junk. Fixes the stray space and doubled slash some Sidearm tenants emit. */
export function cleanHeadshotUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let u = url.replace(/\s+/g, '');
  u = u.replace(/^(https?:\/\/[^/]+)\/{2,}/, '$1/');
  if (!/^https?:\/\/[^/]+\/.+/.test(u) || PLACEHOLDER.test(u)) return null;
  try { return largerHeadshotUrl(new URL(u).toString()); } catch { return null; }
}

/** The side we ask Sidearm's image server for (2026-12): its roster pages request 80 px thumbnails
 *  (`?width=80&quality=90`) or 100 px crops (`images.sidearmdev.com/crop?url=…&width=100&height=100`); the same
 *  server renders any width from the original, never enlarging it (a 300 px original comes back at 300). */
export const HEADSHOT_SIDE = 600;

/** A Sidearm thumbnail address asking for the photo at HEADSHOT_SIDE: the `width` of a school-site `/images/…` file
 *  (and of its CloudFront twin), or the width and height of a `images.sidearmdev.com` crop/resize, scaled together so
 *  the crop keeps its shape. Any other address, or one already at least that wide, is returned unchanged. */
export function largerHeadshotUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  const sidearmServer = u.hostname === 'images.sidearmdev.com' && /^\/(crop|resize)$/i.test(u.pathname);
  if (!sidearmServer && !/^\/images\/\d{4}\//.test(u.pathname)) return url;
  const w = Number(u.searchParams.get('width'));
  if (!Number.isFinite(w) || w <= 0 || w >= HEADSHOT_SIDE) return url;
  const h = Number(u.searchParams.get('height'));
  u.searchParams.set('width', String(HEADSHOT_SIDE));
  if (Number.isFinite(h) && h > 0) u.searchParams.set('height', String(Math.round((h * HEADSHOT_SIDE) / w)));
  return u.toString();
}

/** PrestoSports photos (any `/sports/…` path on a Presto tenant, or the CDN itself) sit behind a bot challenge that refuses hotlinks. */
export const hotlinkable = (url: string | null | undefined): boolean => !!url && !PLACEHOLDER.test(url) && !/prestosports\.com|^https?:\/\/[^/]+\/sports\//i.test(url);
