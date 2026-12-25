import { driftTier } from './kartDetail';
import * as THREE from 'three';
import type { CourseTheme } from './course/CourseTheme';
import { skyPreset } from './course/courseSky';

const flashes = {
  explosion: [0xff4718, 92], storm: [0xacfbff, 72], hit: [0xff6425, 38],
  boost: [0xffaa33, 28], auto: [0x44eeff, 34],
} as const;
const flashRangeSq = 24 * 24;

export class DynamicLightPool {
  readonly light = new THREE.PointLight(0xffffff, 0, 10);
  private readonly dark: boolean;
  private readonly flashPosition = new THREE.Vector3();
  private readonly kartWorldPosition = new THREE.Vector3();
  private hasKart = false;
  private flashColor = 0xffffff;
  private life = 0;
  private peak = 0;

  constructor(scene: THREE.Scene, theme: CourseTheme) {
    this.dark = ['night', 'cave', 'space'].includes(skyPreset(theme));
    scene.add(this.light);
  }

  flash(kind: keyof typeof flashes, x: number, y: number, z: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (this.hasKart) {
      const dx = this.kartWorldPosition.x - x;
      const dy = this.kartWorldPosition.y - y;
      const dz = this.kartWorldPosition.z - z;
      if (dx * dx + dy * dy + dz * dz > flashRangeSq) return;
    }
    const [color, peak] = flashes[kind];
    if (peak < this.peak * this.life ** 2) return;
    this.peak = peak;
    this.life = 1;
    this.flashColor = color;
    this.flashPosition.set(x, y, z);
  }

  update(root: THREE.Object3D | undefined, boost: boolean, auto: boolean, drift: number, dt: number, reduced: boolean) {
    this.hasKart = !!root;
    if (root) root.getWorldPosition(this.kartWorldPosition);
    const elapsed = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.life = reduced ? 0 : Math.max(0, this.life - elapsed / 0.32);
    const flashIntensity = this.peak * this.life ** 2;
    const tier = root ? driftTier(drift) : 0;
    const glow = !!root && (auto || boost || tier > 0);
    const glowIntensity = glow ? (auto ? 24 : boost ? 18 : tier === 2 ? 13 : 8) * (reduced ? 0.45 : 1) : 0;
    const headlightIntensity = root && this.dark ? 13 : 0;
    const baseIntensity = Math.max(glowIntensity, headlightIntensity);
    const { light } = this;
    if (flashIntensity > baseIntensity &&
      (!this.hasKart || this.kartWorldPosition.distanceToSquared(this.flashPosition) <= flashRangeSq)) {
      light.position.copy(this.flashPosition);
      light.color.setHex(this.flashColor);
      light.intensity = flashIntensity;
      light.distance = 16;
    } else if (root && (glow || this.dark)) {
      if (glow) {
        light.position.set(0, 0.7, -1.8);
        light.color.setHex(auto ? 0x44eeff : boost ? 0xffaa33 : tier === 2 ? 0xff9428 : 0x38d8ff);
        light.intensity = glowIntensity;
        light.distance = 10;
      } else {
        light.position.set(0, 1.2, 3.2);
        light.color.setHex(0xffedcc);
        light.intensity = headlightIntensity;
        light.distance = 10;
      }
      root.localToWorld(light.position);
    } else {
      light.intensity = 0;
    }
  }
}
