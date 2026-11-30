// Store a judged headshot (2026-12): one square JPEG per player in the public player-photos bucket, face-centred as
// far as a crop can be without face detection (a portrait is cropped from the top: heads sit in the upper part), EXIF
// stripped, 512 px (and 1024 px @2x when the source has it). Idempotent: the same path is overwritten.
import sharp from 'sharp';
import type { Db } from '../db/client.js';

export const PHOTO_BUCKET = 'player-photos';
export const SIDE = 512, SIDE_2X = 1024;

export interface Stored { url: string; url2x: string | null; px: number }

/** Square crop: the full short side, taken from the top of a portrait (heads) or the centre of a landscape. */
export async function squareJpeg(buf: Buffer, side: number): Promise<{ jpeg: Buffer; px: number }> {
  const img = sharp(buf, { limitInputPixels: 40_000_000 }).rotate();
  const meta = await img.metadata();
  const w = meta.width ?? 0, h = meta.height ?? 0;
  const short = Math.min(w, h);
  const left = Math.max(0, Math.round((w - short) / 2));
  // A portrait: the square from the top, leaving a little headroom (6% of the overflow).
  const top = h > w ? Math.round((h - short) * 0.06) : Math.max(0, Math.round((h - short) / 2));
  const px = Math.min(side, short);
  const jpeg = await img.extract({ left, top, width: short, height: short }).resize(px, px, { fit: 'cover', withoutEnlargement: true }).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
  return { jpeg, px };
}

const publicUrl = (db: Db, path: string) => db.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;

/** Write `<area>/<id>.jpg` (and `@2x` when the source is big enough) and return the public addresses. A cache
 *  buster (the stored size) is added to the URL so a replaced photo shows at once through the CDN. */
export async function storeHeadshot(db: Db, area: 'pro' | 'college', id: string | number, buf: Buffer): Promise<Stored> {
  const one = await squareJpeg(buf, SIDE);
  const path = `${area}/${id}.jpg`;
  const up = await db.storage.from(PHOTO_BUCKET).upload(path, one.jpeg, { contentType: 'image/jpeg', upsert: true, cacheControl: '86400' });
  if (up.error) throw new Error(`photo upload ${path}: ${up.error.message}`);
  let url2x: string | null = null;
  if (one.px >= SIDE) {
    const two = await squareJpeg(buf, SIDE_2X);
    if (two.px > SIDE) {
      const p2 = `${area}/${id}@2x.jpg`;
      const r = await db.storage.from(PHOTO_BUCKET).upload(p2, two.jpeg, { contentType: 'image/jpeg', upsert: true, cacheControl: '86400' });
      if (!r.error) url2x = `${publicUrl(db, p2)}?v=${two.px}`;
    }
  }
  return { url: `${publicUrl(db, path)}?v=${one.px}`, url2x, px: one.px };
}
