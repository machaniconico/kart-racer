import { driftTier } from './kartDetail';
import * as THREE from 'three';
import { mulberry32 } from './course/atmosphere';
import { HIT_SQUASH_TIME } from './itemVisuals';

const random = mulberry32(0x3de8ff);
const tracks = Array.from({ length: 32 }, () => ({
  phase: random(), fan: 0.25 + random(), lift: 0.14 + random() * 0.65, rate: 2.7 + random() * 2,
}));
const tierTwoColors = [0xff8c1a, 0xfff8dc, 0xffe14d] as const;
const forward = new THREE.Vector3(0, 0, 1);

export class DriftSparkSystem extends THREE.InstancedMesh {
  private tier = 0;
  private pop = -Infinity;
  private readonly streak = new THREE.Object3D();
  private readonly direction = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  constructor() {
    super(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({
      transparent: true, blending: THREE.AdditiveBlending, toneMapped: false, depthWrite: false,
    }), 52);
    this.visible = false;
    this.count = 0;
    this.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -2), 6);
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.setColorAt(0, this.tint);
    this.instanceColor!.setUsage(THREE.DynamicDrawUsage);
  }

  update(drift: number, speed: number, time: number, sinceHit: number, reduced: boolean) {
    const tier = driftTier(drift);
    if (tier > this.tier) this.pop = time;
    if (reduced || drift < 0.15) this.pop = -Infinity;
    this.tier = tier;
    this.count = 0;
    const n = drift < 0.15 ? 0 : reduced ? 6 : tier === 2 ? 32 : tier === 1 ? 20 : 10;
    const color = tier === 2 ? tierTwoColors[0] : tier === 1 ? 0x3de8ff : 0xd6fff2;
    const thickness = tier === 2 ? 1.25 : 1;
    const travel = 1.3 + Math.min(3, Math.abs(speed) * 0.075);
    for (let i = 0; i < n; i++) {
      const path = tracks[i];
      const t = (path.phase + (reduced ? 0 : time * path.rate)) % 1;
      const side = i % 2 ? -1 : 1;
      const dx = side * path.fan * (0.65 + tier * 0.56);
      const height = path.lift * (0.72 + tier * 0.27);
      this.streak.position.set(side * 1.02 + dx * t, 0.13 + height * 4 * t * (1 - t), -0.95 - travel * t);
      this.direction.set(dx, height * (4 - 8 * t), -travel);
      this.write(tier === 2 ? tierTwoColors[i % tierTwoColors.length] : color, (1 - t) * (reduced ? 1 : 5.2),
        (0.06 + travel * (0.028 + tier * 0.033)) * (1 - 0.55 * t) * 1.45, thickness);
    }
    const hit = sinceHit < HIT_SQUASH_TIME;
    const progress = (hit ? sinceHit : time - this.pop) / HIT_SQUASH_TIME;
    if (!reduced && progress < 1) {
      for (let i = 0; i < 20; i++) {
        const angle = Math.floor(i / 2) * Math.PI / 5;
        this.direction.set(Math.cos(angle), 0.35 + (i % 3) * 0.31, Math.sin(angle));
        this.streak.position.set(i % 2 ? -1 : 1, 0.2, -1).addScaledVector(this.direction, 0.16 + progress * 1.8);
        this.write(hit ? (i % 4 < 2 ? 0xffffff : 0xff5923)
          : tier === 2 ? tierTwoColors[i % tierTwoColors.length] : i % 4 < 2 ? 0xffffff : color,
        6 * (1 - progress), 0.58 * (1 - progress), thickness);
      }
    }
    this.visible = this.count > 0;
    if (this.visible) this.instanceMatrix.needsUpdate = this.instanceColor!.needsUpdate = true;
  }

  private write(color: number, brightness: number, length: number, thickness: number) {
    const s = this.streak;
    s.quaternion.setFromUnitVectors(forward, this.direction.normalize());
    s.scale.set(0.058 * thickness, 0.054 * thickness, length);
    s.updateMatrix();
    this.setMatrixAt(this.count, s.matrix);
    this.setColorAt(this.count++, this.tint.setHex(color).multiplyScalar(brightness));
  }
}
