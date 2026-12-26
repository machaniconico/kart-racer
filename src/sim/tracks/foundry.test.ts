import { expect, it } from 'vitest';
import { sampleTrack } from '../track';
import { getTrack } from './index';

it('carries the boost line from the foot of the ramp onto the casting floor', () => {
  const track = getTrack('foundry');
  const panels = track.def.surfaces.filter(zone => zone.kind === 'boost');
  expect(panels).toHaveLength(2);
  expect(sampleTrack(track, panels[0].from).y).toBeLessThan(0);
  expect(sampleTrack(track, panels[1].to).y).toBeGreaterThan(6);
  const press = track.def.barriers![0];
  for (let d = press.from; d <= press.to; d++) expect(sampleTrack(track, d).y).toBeCloseTo(24, 0);
});
