// Store a judged headshot (2026-12): one square JPEG per player in the public player-photos bucket, face-centred as
// far as a crop can be without face detection (a portrait is cropped from the top: heads sit in the upper part), EXIF
// stripped, 512 px (and 1024 px @2x when the source has it). Idempotent: the same path is overwritten.
import sharp from 'sharp';
import type { Db } from '../db/client.js';

export const PHOTO_BUCKET = 'player-photos';
export const SIDE = 512, SIDE_2X = 1024;

export interface Stored { url: string; url2x: string | null; px: number }

/** Where the face is, from skin tones on a small copy (no face detector in the service): the topmost dense band of
 *  skin-coloured rows is the head of a standing or seated person; its columns give the width. Null when nothing
 *  convincing is found (a crowd shot, a silhouette, odd lighting). Coordinates in source pixels. */
export async function locateFace(buf: Buffer): Promise<{ cx: number; cy: number; size: number; w: number; h: number } | null> {
  const img = sharp(buf, { limitInputPixels: 40_000_000 }).rotate().flatten({ background: '#ffffff' });
  const meta = await img.metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  if (!W || !H) return null;
  const sw = 160, sh = Math.max(1, Math.round((H / W) * sw));
  const { data } = await img.resize(sw, sh, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const skin = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i += 1) {
    const r = data[i * 3]!, g = data[i * 3 + 1]!, b = data[i * 3 + 2]!;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    skin[i] = cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && r > 60 && r > b ? 1 : 0;
  }
  const rows = new Array<number>(sh).fill(0);
  for (let y = 0; y < sh; y += 1) for (let x = 0; x < sw; x += 1) rows[y]! += skin[y * sw + x]!;
  // The topmost band of rows with enough skin, at least 3% of the height tall; a thin band (a crowd, a hand) is skipped.
  const minRow = Math.max(3, sw * 0.05), minBand = Math.max(3, Math.round(sh * 0.03));
  let y0 = -1, y1 = -1;
  for (let y = 0; y < sh; y += 1) {
    if (rows[y]! >= minRow) { if (y0 < 0) y0 = y; y1 = y; }
    else if (y0 >= 0) { if (y1 - y0 + 1 >= minBand) break; y0 = -1; y1 = -1; }
  }
  if (y0 < 0 || y1 - y0 + 1 < minBand) return null;
  // The head band is the first stretch of the face: cap it at a plausible head height (its own width, found below).
  const cols = new Array<number>(sw).fill(0);
  for (let y = y0; y <= y1; y += 1) for (let x = 0; x < sw; x += 1) cols[x]! += skin[y * sw + x]!;
  const minCol = Math.max(2, (y1 - y0 + 1) * 0.3);
  let best = { x0: 0, x1: -1 }, cur = { x0: 0, x1: -1 };
  for (let x = 0; x <= sw; x += 1) {
    if (x < sw && cols[x]! >= minCol) { if (cur.x1 < cur.x0) cur = { x0: x, x1: x }; else cur.x1 = x; }
    else { if (cur.x1 - cur.x0 > best.x1 - best.x0) best = { ...cur }; cur = { x0: x + 1, x1: x }; }
  }
  if (best.x1 < best.x0) return null;
  const fw = best.x1 - best.x0 + 1;
  const fh = Math.min(y1 - y0 + 1, Math.round(fw * 1.4));
  if (fw < sw * 0.04) return null;
  const scale = W / sw;
  return { cx: ((best.x0 + best.x1 + 1) / 2) * scale, cy: (y0 + fh / 2) * scale, size: Math.max(fw, fh) * scale, w: W, h: H };
}

/** Square crop, face first. With a face found, the square is about four and a half heads wide, centred on the face
 *  (a little headroom above it), never smaller than 300 px of the source, never larger than the short side: a
 *  full-length photo zooms in, a head-and-shoulders portrait keeps its framing. Without a face, a tall photo takes
 *  its upper part (the square's side is the smaller of the width and 60% of the height, placed by sharp's attention
 *  strategy) and a landscape is attention-cropped whole. Never enlarged. */
export async function squareJpeg(buf: Buffer, side: number): Promise<{ jpeg: Buffer; px: number }> {
  const img = sharp(buf, { limitInputPixels: 40_000_000 }).rotate().flatten({ background: '#ffffff' });
  const meta = await img.metadata();
  const w = meta.width ?? 0, h = meta.height ?? 0;
  const short = Math.min(w, h);
  const face = await locateFace(buf).catch(() => null);
  // A "face" under a tenth of the short side is a patch of skin somewhere else (a hand, a crowd): the plain crop is
  // safer. And the square never zooms past half the short side, so a studio portrait keeps its shoulders.
  if (face && face.size >= short * 0.1) {
    const square = Math.round(Math.min(short, Math.max(300, short * 0.5, face.size * 4.5)));
    const left = Math.round(Math.min(Math.max(0, face.cx - square / 2), w - square));
    const top = Math.round(Math.min(Math.max(0, face.cy - square * 0.42), h - square));
    const px = Math.min(side, square);
    const jpeg = await img.extract({ left, top, width: square, height: square }).resize(px, px, { fit: 'cover', withoutEnlargement: true }).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
    return { jpeg, px };
  }
  const tall = h >= w * 1.2;
  const square = tall ? Math.min(w, Math.round(h * 0.6)) : short;
  const px = Math.min(side, square);
  const region = tall ? img.extract({ left: 0, top: 0, width: w, height: Math.min(h, Math.round(h * 0.6)) }) : img;
  const jpeg = await region.resize(px, px, { fit: 'cover', position: sharp.strategy.attention, withoutEnlargement: true }).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
  return { jpeg, px };
}

const publicUrl = (db: Db, path: string) => db.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;

/** Write `<area>/<id>.jpg` (or `<area>/<id>-<variant>.jpg`: pro keeps its club and Commons photos side by side, so
 *  each team can show one look, 2026-12-19) and `@2x` when the source is big enough, and return the public addresses.
 *  A cache buster (the stored size) is added to the URL so a replaced photo shows at once through the CDN. */
export async function storeHeadshot(db: Db, area: 'pro' | 'college', id: string | number, buf: Buffer, variant?: 'club' | 'commons'): Promise<Stored> {
  const one = await squareJpeg(buf, SIDE);
  const base = variant ? `${area}/${id}-${variant}` : `${area}/${id}`;
  const path = `${base}.jpg`;
  const up = await db.storage.from(PHOTO_BUCKET).upload(path, one.jpeg, { contentType: 'image/jpeg', upsert: true, cacheControl: '86400' });
  if (up.error) throw new Error(`photo upload ${path}: ${up.error.message}`);
  let url2x: string | null = null;
  if (one.px >= SIDE) {
    const two = await squareJpeg(buf, SIDE_2X);
    if (two.px > SIDE) {
      const p2 = `${base}@2x.jpg`;
      const r = await db.storage.from(PHOTO_BUCKET).upload(p2, two.jpeg, { contentType: 'image/jpeg', upsert: true, cacheControl: '86400' });
      if (!r.error) url2x = `${publicUrl(db, p2)}?v=${two.px}`;
    }
  }
  return { url: `${publicUrl(db, path)}?v=${one.px}`, url2x, px: one.px };
}
