import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AtmosphereSystem } from './atmosphere';
import { meadow } from './themes/meadow';
import { canyon } from './themes/canyon';
import { snowpeak } from './themes/snowpeak';
import { neon } from './themes/neon';
import { harbor } from './themes/harbor';
import { forest } from './themes/forest';
import { volcano } from './themes/volcano';
import { skyline } from './themes/skyline';
import { dunes } from './themes/dunes';
import { garden } from './themes/garden';
import { speedway } from './themes/speedway';
import { bayou } from './themes/bayou';
import { cavern } from './themes/cavern';
import { temple } from './themes/temple';
import { serpentine } from './themes/serpentine';
import { lunar } from './themes/lunar';
import { summit } from './themes/summit';
import { chasm } from './themes/chasm';
import { velodrome } from './themes/velodrome';
import { spire } from './themes/spire';
import { aqueduct } from './themes/aqueduct';

const ALL_THEMES = {
  meadow, canyon, snowpeak, neon, harbor, forest, volcano, skyline,
  dunes, garden, speedway, bayou, cavern, temple, serpentine, lunar,
  summit, chasm, velodrome, spire, aqueduct,
};

describe('AtmosphereSystem & theme atmosphere specs', () => {
  it('defines atmosphere and dust color for all 21 course themes', () => {
    for (const [id, theme] of Object.entries(ALL_THEMES)) {
      expect(theme.atmosphere, `${id}.atmosphere`).toBeDefined();
      expect(theme.atmosphere!.count, `${id}.count`).toBeGreaterThanOrEqual(80);
      expect(theme.atmosphere!.count, `${id}.count`).toBeLessThanOrEqual(240);
      expect(theme.colors.dust, `${id}.colors.dust`).toBeTypeOf('number');
    }
  });

  it('updates particle positions around the anchor and hides under reduced motion', () => {
    const sys = new AtmosphereSystem(snowpeak.atmosphere!);
    const anchor = new THREE.Vector3(100, 10, -50);
    sys.update(anchor, 1.0, 1.5, false);
    expect(sys.points.visible).toBe(true);
    const pos = sys.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(pos.count).toBe(snowpeak.atmosphere!.count);
    const firstX = pos.getX(0);
    sys.update(anchor, 2.0, 1.5, false);
    expect(pos.getX(0)).not.toBe(firstX);

    sys.update(anchor, 3.0, 1.5, true);
    expect(sys.points.visible).toBe(false);
    sys.dispose();
  });
});
