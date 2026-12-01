import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { GOOD_SIDE, SILHOUETTE_BYTES, isSilhouette, judge, md5 } from '../../src/photos/quality.js';
import { squareJpeg } from '../../src/photos/store.js';
import { commonsUrl } from '../../src/jobs/pro/photos.js';

/** A noisy "photo" (lots of edges) or a flat one, at a size. */
async function image(w: number, h: number, kind: 'noise' | 'flat' | 'blur'): Promise<Buffer> {
  if (kind === 'flat') return sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 120, b: 120 } } }).png().toBuffer();
  const raw = Buffer.alloc(w * h * 3);
  let seed = 7;
  for (let i = 0; i < raw.length; i += 1) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; raw[i] = seed % 256; }
  const img = sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  return kind === 'blur' ? img.blur(20).png().toBuffer() : img.png().toBuffer();
}

describe('headshot quality', () => {
  it('knows the provider silhouette by its size or hash', () => {
    expect(isSilhouette(Buffer.alloc(SILHOUETTE_BYTES))).toBe(true);
    expect(isSilhouette(Buffer.alloc(5000))).toBe(false);
    expect(md5(Buffer.from('x'))).toBe('9dd4e461268c8034f5c8564e155c67a6');
  });
  it('grades a sharp portrait good from 400 px, low below, and refuses tiny, flat, blurred and banner-shaped images', async () => {
    expect(await judge(await image(500, 650, 'noise'))).toMatchObject({ ok: true, grade: 'good', width: 500, height: 650 });
    expect(await judge(await image(150, 150, 'noise'))).toMatchObject({ ok: true, grade: 'low' });
    expect(await judge(await image(150, 150, 'noise'), { allowLow: false })).toEqual({ ok: false, reason: 'tiny' });
    expect(await judge(await image(80, 80, 'noise'))).toEqual({ ok: false, reason: 'tiny' });
    expect(await judge(await image(500, 500, 'flat'))).toEqual({ ok: false, reason: 'blank' });
    expect(await judge(await image(300, 300, 'blur'))).toMatchObject({ ok: false });
    expect(await judge(await image(1200, 300, 'noise'))).toEqual({ ok: false, reason: 'shape' });
    expect(await judge(Buffer.from('not an image'))).toEqual({ ok: false, reason: 'unreadable' });
    expect(await judge(Buffer.alloc(0))).toEqual({ ok: false, reason: 'unreadable' });
    expect(GOOD_SIDE).toBe(400);
  });
  it('crops a square from the upper part of a tall photo and never enlarges', async () => {
    const out = await squareJpeg(await image(400, 800, 'noise'), 512);
    expect(out.px).toBe(400);
    // A full-length photo (very tall): the square is 60% of the height, so the face is bigger.
    expect((await squareJpeg(await image(600, 1800, 'noise'), 2000)).px).toBe(600);
    expect((await squareJpeg(await image(1000, 1800, 'noise'), 2000)).px).toBe(1000);
    const meta = await sharp(out.jpeg).metadata();
    expect([meta.width, meta.height]).toEqual([400, 400]);
    const big = await squareJpeg(await image(1600, 1000, 'noise'), 512);
    expect(big.px).toBe(512);
  });
  it('builds the Commons file address', () => {
    expect(commonsUrl('File:Dario Quist 2026.jpg')).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Dario_Quist_2026.jpg?width=1024');
    expect(commonsUrl('A b.png', 512)).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/A_b.png?width=512');
  });

  it('judges a transparent PNG by its picture, not its hidden colour', async () => {
    // A detailed picture with an alpha channel (CF Montréal's player cards are 1080x1350 RGBA PNGs).
    const w = 600, h = 750, raw = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4, v = ((x >> 3) + (y >> 3)) % 2 ? 230 : 30;
      raw[i] = v; raw[i + 1] = v; raw[i + 2] = v; raw[i + 3] = x < 20 || x > w - 20 ? 0 : 255;
    }
    const png = await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
    expect((await judge(png)).ok).toBe(true);
    const { jpeg } = await squareJpeg(png, 512);
    expect((await sharp(jpeg).metadata()).channels).toBe(3);
  });
});
