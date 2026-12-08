import { describe, expect, it } from 'vitest';

import { PHOTO_SKIP_NOTE, PHOTO_TARGET_SKIP } from '../../src/jobs/statAudit.js';

describe('leagues left out of the pro headshot targets', () => {
  it('are exactly the ones Evan chose on 2026-12-08', () => {
    expect([...PHOTO_TARGET_SKIP.keys()].sort((a, b) => a - b)).toEqual([15, 256, 523, 909, 1116, 1118, 1186]);
  });
  it('are all named in the note the audit labels carry', () => {
    for (const name of PHOTO_TARGET_SKIP.values()) expect(PHOTO_SKIP_NOTE).toContain(name);
    expect(PHOTO_SKIP_NOTE).toBe('not counted: MLS Next Pro, USL League Two, NISA, WPSL, NPSL, FIFA Club World Cup, Club World Cup play-in');
  });
});
