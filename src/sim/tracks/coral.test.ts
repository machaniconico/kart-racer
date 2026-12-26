import { expect, it } from 'vitest';
import { sampleTrack } from '../track';
import { getTrack } from './index';

it('places the boost on the second swell beyond the reef split', () => {
  const track = getTrack('coral');
  const boost = track.def.surfaces.find(zone => zone.kind === 'boost')!;
  expect(boost.from).toBeGreaterThan(track.def.splits![0].to);
  const heights = [921, 991, 1061, 1131, 1201].map(d => sampleTrack(track, d).y);
  expect(heights.map(Math.round)).toEqual([7, 0, 7, 0, 7]);
  expect(sampleTrack(track, boost.to).y).toBeGreaterThan(sampleTrack(track, boost.from).y);
});
