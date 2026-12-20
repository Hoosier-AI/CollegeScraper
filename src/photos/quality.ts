// Is this a headshot we can show? (2026-12) The checks every photo source goes through before a file is stored:
// the provider's grey silhouette (one file, served for about one player in six), a readable image, a short side
// big enough to look like a face at the sizes the site and Plaibook draw it, a sane aspect, and enough detail (a
// blurred or near-blank image has almost no edge energy). Pure except for sharp; tests/photos/quality.test.ts.
import { createHash } from 'node:crypto';
import sharp from 'sharp';

/** API-Sports' "no photo" PNG: 5,192 bytes, the same file for every player without one (measured 2026-11-30). */
export const SILHOUETTE_MD5 = new Set(['430d67fd79ad0a355b212d5780886e34']);
export const SILHOUETTE_BYTES = 5192;

export const md5 = (buf: Buffer): string => createHash('md5').update(buf).digest('hex');
export const isSilhouette = (buf: Buffer): boolean => buf.length === SILHOUETTE_BYTES || SILHOUETTE_MD5.has(md5(buf));

export type Grade = 'good' | 'low';
export type Reason = 'silhouette' | 'unreadable' | 'tiny' | 'shape' | 'blank' | 'blurred';
export type Judgement = { ok: true; grade: Grade; width: number; height: number; sharpness: number } | { ok: false; reason: Reason };

const PIXEL_LIMIT = 40_000_000;
/** The short side a headshot needs to be `good` (drawn up to 512 px on a player page and in a deck), and the least
 *  we accept at all (`low`: the provider's 150 px, better than initials). */
export const GOOD_SIDE = 400, MIN_SIDE = 120;

/** Edge energy on a 256 px greyscale copy: the mean absolute Laplacian. A sharp portrait is well above 6, a
 *  blurred or flat image under 2. */
export async function sharpness(buf: Buffer): Promise<number> {
  const { data, info } = await sharp(buf, { limitInputPixels: PIXEL_LIMIT })// A PNG's transparent parts are judged as white, not as their (often black) hidden colour.
    .rotate().flatten({ background: '#ffffff' }).greyscale().resize(256, 256, { fit: 'inside' })
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0] }).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum += data[i]!;
  return info.width * info.height ? sum / (info.width * info.height) : 0;
}

/** Judge a candidate headshot. */
/** `studio`: the provider's headshots (a face on a plain white backdrop) have little edge energy however sharp they
 *  are (Seattle's 2026 set measured 1.9-2.9), so the blur test is skipped for them (2026-12-20); silhouette, size,
 *  shape and blank tests still apply. */
export async function judge(buf: Buffer, o: { allowLow?: boolean; studio?: boolean } = {}): Promise<Judgement> {
  if (!buf.length) return { ok: false, reason: 'unreadable' };
  if (isSilhouette(buf)) return { ok: false, reason: 'silhouette' };
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
  try { meta = await sharp(buf, { limitInputPixels: PIXEL_LIMIT }).metadata(); } catch { return { ok: false, reason: 'unreadable' }; }
  const w = meta.width ?? 0, h = meta.height ?? 0;
  if (!w || !h) return { ok: false, reason: 'unreadable' };
  const short = Math.min(w, h), long = Math.max(w, h);
  if (short < MIN_SIDE) return { ok: false, reason: 'tiny' };
  // A banner, a strip or a crest-shaped square-with-text: a headshot is between 1:1.6 and 1.6:1 (a portrait crop
  // from a wider photo is made in store.ts, from a photo that is not too wide to start with: up to 2.2:1).
  if (long / short > 2.2) return { ok: false, reason: 'shape' };
  let s: number;
  try { s = await sharpness(buf); } catch { return { ok: false, reason: 'unreadable' }; }
  if (s < 1.5) return { ok: false, reason: 'blank' };
  if (s < 3 && short < GOOD_SIDE && !o.studio) return { ok: false, reason: 'blurred' };
  const grade: Grade = short >= GOOD_SIDE ? 'good' : 'low';
  if (grade === 'low' && o.allowLow === false) return { ok: false, reason: 'tiny' };
  return { ok: true, grade, width: w, height: h, sharpness: Math.round(s * 100) / 100 };
}
