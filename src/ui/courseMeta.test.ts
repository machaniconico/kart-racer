import { describe, expect, it } from 'vitest';
import { TRACK_IDS } from '../sim';
import { COURSE_META } from './courseMeta';

describe('COURSE_META', () => {
  it('provides tags and a non-empty summary for all 21 courses', () => {
    for (const id of TRACK_IDS) {
      const meta = COURSE_META[id];
      expect(meta, id).toBeDefined();
      expect(meta.tags.length, `${id}.tags`).toBeGreaterThanOrEqual(2);
      expect(meta.summary.length, `${id}.summary`).toBeGreaterThan(5);
    }
  });
});
