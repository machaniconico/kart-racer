import { driftTier } from './kartDetail';
import * as THREE from 'three';
import type { CourseTheme } from './course/CourseTheme';
import { skyPreset } from './course/courseSky';

const flashes = {
  explosion: [0xff4718, 66], storm: [0xacfbff, 52], hit: [0xff6425, 26],
  boost: [0xffaa33, 18], auto: [0x44eeff, 22],
} as const;

export class DynamicLightPool {
  readonly kartGlow = new THREE.PointLight(0xffffff, 0, 6);
  readonly eventFlash = new THREE.PointLight(0xffffff, 0, 10);
  readonly headlight = new THREE.PointLight(0xffedcc, 0, 9);
  private readonly dark: boolean;
  private life = 0;
  private peak = 0;

  constructor(scene: THREE.Scene, theme: CourseTheme) {
    this.dark = ['night', 'cave', 'space'].includes(skyPreset(theme));
    scene.add(this.kartGlow, this.eventFlash, this.headlight);
  }

  flash(kind: keyof typeof flashes, x: number, y: number, z: number) {
    const [color, peak] = flashes[kind];
    if (peak < this.peak * this.life ** 2) return;
    this.peak = peak;
    this.life = 1;
    this.eventFlash.color.setHex(color);
    this.eventFlash.position.set(x, y, z);
  }

  update(root: THREE.Object3D | undefined, boost: boolean, auto: boolean, drift: number, dt: number, reduced: boolean) {
    this.life = reduced ? 0 : Math.max(0, this.life - dt / 0.32);
    this.eventFlash.intensity = this.peak * this.life ** 2;
    this.headlight.intensity = root && this.dark ? 13 : 0;
    this.kartGlow.intensity = 0;
    if (!root) return;
    root.localToWorld(this.kartGlow.position.set(0, 0.7, -1.8));
    root.localToWorld(this.headlight.position.set(0, 1.2, 3.2));
    const tier = driftTier(drift);
    if (auto || boost || tier > 0) {
      this.kartGlow.color.setHex(auto ? 0x44eeff : boost ? 0xffaa33 : tier === 2 ? 0xff9428 : 0x38d8ff);
      this.kartGlow.intensity = (auto ? 16 : boost ? 12 : tier === 2 ? 8 : 5) * (reduced ? 0.45 : 1);
    }
  }
}
