import { expect, it } from 'vitest';
import { getTrack } from './index';

it('keeps the exposed bridge level and fully inside its deck', () => {
  const track = getTrack('aurora');
  for (const zone of track.def.surfaces.filter(zone => zone.kind === 'fall')) {
    expect(track.def.decks).toContainEqual({ from: zone.from, to: zone.to });
    for (const sample of track.samples.filter(p => p.distance >= zone.from && p.distance <= zone.to))
      expect(sample.y).toBeCloseTo(32, 5);
  }
});
