import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { judge } from '../../src/photos/quality.js';

// A provider studio headshot (Seattle, 2026): sharp, but a white backdrop keeps its edge energy under the blur bar.
const studio = readFileSync(new URL('../fixtures/photos/provider-studio.png', import.meta.url));

describe('provider studio headshots (2026-12-20)', () => {
  it('are refused by the plain blur test', async () => {
    expect(await judge(studio)).toMatchObject({ ok: false, reason: 'blurred' });
  });
  it('pass when judged as studio photos', async () => {
    expect(await judge(studio, { studio: true })).toMatchObject({ ok: true, grade: 'low', width: 150, height: 150 });
  });
});
