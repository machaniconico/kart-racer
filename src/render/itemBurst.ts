import * as THREE from 'three';
import type { RaceEvent } from '../sim/types';

const STORM_FLASH = Object.freeze({ color: '#c1e7ff', intensity: 0.32 });
const HIT_FLASH = Object.freeze({ color: '#ff6545', intensity: 0.24 });
const GOLD_FLASH = Object.freeze({ color: '#ffd65c', intensity: 0.12 });
const CYAN_FLASH = Object.freeze({ color: '#65e5ff', intensity: 0.15 });

/** HUD priority is independent of event order. The sim calls the global lightning event `storm`. */
export function itemScreenFlash(events: readonly RaceEvent[], localKartId: number): { color: string; intensity: number } | null {
  let hit = false;
  let boost = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.type === 'storm') return STORM_FLASH;
    if (event.kartId !== localKartId) continue;
    if (event.type === 'hit') hit = true;
    const value = event.value ?? 0;
    if (event.type === 'boost' && value > boost) boost = value;
  }
  return hit ? HIT_FLASH : boost >= 3 ? CYAN_FLASH : boost >= 2 ? GOLD_FLASH : null;
}

export type BurstKind = 'use' | 'boost' | 'hit' | 'explosion' | 'zap' | 'shield';

interface BurstSlot {
  x: number; y: number; z: number;
  age: number; duration: number; radius: number; color: number;
  vx: number; vy: number; vz: number;
}

type DrawBurst = (slot: BurstSlot, progress: number, motion: number, matrix: THREE.Matrix4) => number;

function glowMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
  });
  // A separate alpha attribute lets overlapping bursts fade independently without extra draws.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float instanceOpacity;\nvarying float vInstanceOpacity;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvInstanceOpacity = instanceOpacity;',
    );
    shader.fragmentShader = 'varying float vInstanceOpacity;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstanceOpacity;',
    );
  };
  return material;
}

class BurstPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly slots: BurstSlot[];
  private readonly alpha: THREE.InstancedBufferAttribute;
  private readonly matrix = new THREE.Matrix4();
  private readonly tint = new THREE.Color();
  private replace = 0;

  constructor(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material,
    private readonly capacity: number, private readonly draw: DrawBurst) {
    this.slots = Array.from({ length: capacity }, () => ({ x: 0, y: 0, z: 0, age: 0, duration: 0, radius: 0, color: 0, vx: 0, vy: 0, vz: 0 }));
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false; // Instances move in world space, outside the base geometry bounds.
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceOpacity', this.alpha);
    parent.add(this.mesh);
  }

  spawn(x: number, y: number, z: number, color: number, duration: number, radius: number, motion: number,
    vx = 0, vy = 0, vz = 0): void {
    const index = this.mesh.count < this.capacity ? this.mesh.count++ : this.replace++ % this.capacity;
    const slot = this.slots[index];
    slot.x = x; slot.y = y; slot.z = z;
    slot.vx = vx; slot.vy = vy; slot.vz = vz;
    slot.color = color; slot.age = 0; slot.duration = duration; slot.radius = radius;
    this.write(index, slot, 0, motion);
    this.commit();
  }

  update(dt: number, motion: number, durationScale: number): void {
    if (this.mesh.count === 0) return;
    for (let i = 0; i < this.mesh.count;) {
      const slot = this.slots[i];
      slot.age += dt;
      const progress = slot.age / (slot.duration * durationScale);
      if (progress >= 1) {
        // Recycle expired slots at the tail so only live instances are drawn.
        const last = --this.mesh.count;
        this.slots[i] = this.slots[last];
        this.slots[last] = slot;
      } else {
        this.write(i++, slot, progress, motion);
      }
    }
    if (this.mesh.count > 0) this.commit();
  }

  clear(): void {
    this.mesh.count = 0;
    this.replace = 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }

  private write(index: number, slot: BurstSlot, progress: number, motion: number): void {
    this.alpha.setX(index, this.draw(slot, progress, motion, this.matrix));
    this.mesh.setMatrixAt(index, this.matrix);
    this.mesh.setColorAt(index, this.tint.setHex(slot.color));
  }

  private commit(): void {
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }
}

const drawRing: DrawBurst = (slot, t, motion, matrix) => {
  const radius = (0.55 + (1 - (1 - t) ** 3) * slot.radius) * motion;
  matrix.makeScale(radius, 1, radius).setPosition(slot.x, slot.y, slot.z);
  return (1 - t) ** 2;
};

const drawCore: DrawBurst = (slot, t, motion, matrix) => {
  const radius = (0.35 + Math.sin(t * Math.PI * 0.85) * slot.radius) * motion;
  matrix.makeScale(radius, radius, radius).setPosition(slot.x, slot.y, slot.z);
  return 0.95 * (1 - t) ** 2;
};

const drawSpark: DrawBurst = (slot, t, motion, matrix) => {
  const age = slot.age;
  const scale = slot.radius * (1 - t * 0.72) * motion;
  matrix.makeScale(scale, scale * 1.35, scale).setPosition(
    slot.x + slot.vx * age * motion,
    slot.y + (slot.vy - 9 * age) * age * motion,
    slot.z + slot.vz * age * motion,
  );
  return 1 - t;
};

const drawColumn: DrawBurst = (slot, t, motion, matrix) => {
  const height = 8 * motion;
  const width = (1 - 0.75 * t) * motion;
  matrix.makeScale(width, height, width).setPosition(slot.x, slot.y + height / 2, slot.z);
  return (1 - t) ** 2;
};

/** Fixed-size world-space pools. Spawn/update only write preallocated slots and attributes. */
export class ItemBurstSystem {
  private readonly material = glowMaterial();
  private readonly rings: BurstPool;
  private readonly cores: BurstPool;
  private readonly sparks: BurstPool;
  private readonly columns: BurstPool;
  private sparkPhase = 0;
  private reducedMotion = false;
  private disposed = false;

  /** Attach to an untransformed scene root; x/y/z are the effect's world-space origin. */
  constructor(parent: THREE.Object3D) {
    this.rings = new BurstPool(parent, new THREE.RingGeometry(0.84, 1, 32).rotateX(-Math.PI / 2), this.material, 12, drawRing);
    this.cores = new BurstPool(parent, new THREE.IcosahedronGeometry(1, 1), this.material, 8, drawCore);
    this.sparks = new BurstPool(parent, new THREE.OctahedronGeometry(1), this.material, 96, drawSpark);
    const lightning = new THREE.CylinderGeometry(0.19, 0.31, 1, 5, 6);
    const vertices = lightning.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      // Offset each horizontal slice so the silhouette reads as a jagged bolt.
      const level = Math.round((vertices.getY(i) + 0.5) * 6);
      if (level > 0 && level < 6) vertices.setX(i, vertices.getX(i) + (level % 2 ? 0.32 : -0.26));
    }
    this.columns = new BurstPool(parent, lightning, this.material, 8, drawColumn);
  }

  spawn(kind: BurstKind, x: number, y: number, z: number, color?: number): void {
    if (this.disposed || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const motion = this.reducedMotion ? 0.48 : 1;
    switch (kind) {
      case 'explosion': {
        const tint = color ?? 0xff773d;
        this.rings.spawn(x, y + 0.08, z, tint, 0.5, 6.2, motion);
        this.cores.spawn(x, y, z, tint, 0.34, 2.4, motion);
        this.scatter(x, y, z, tint, 24, 11, motion);
        break;
      }
      case 'hit': {
        const tint = color ?? 0xff543c;
        this.rings.spawn(x, y, z, tint, 0.34, 3.2, motion);
        this.cores.spawn(x, y, z, tint, 0.25, 1.25, motion);
        this.scatter(x, y, z, tint, 14, 8, motion);
        break;
      }
      case 'zap': {
        const tint = color ?? 0xc1e7ff;
        this.columns.spawn(x, y, z, tint, 0.35, 1, motion);
        this.rings.spawn(x, y + 0.08, z, tint, 0.33, 3.8, motion);
        this.scatter(x, y, z, tint, 10, 7, motion);
        break;
      }
      case 'shield': {
        const tint = color ?? 0x60ffb5;
        this.rings.spawn(x, y, z, tint, 0.38, 2.8, motion);
        this.scatter(x, y, z, tint, 10, 4.5, motion);
        break;
      }
      case 'boost':
        this.scatter(x, y, z, color ?? 0xffc641, 14, 9, motion);
        break;
      case 'use':
        this.scatter(x, y, z, color ?? 0xffef93, 10, 5, motion);
        break;
    }
  }

  private scatter(x: number, y: number, z: number, color: number, count: number, speed: number, motion: number): void {
    const turn = Math.PI * 2;
    const phase = this.sparkPhase;
    this.sparkPhase = (phase + 2.399963) % turn;
    for (let i = 0; i < count; i++) {
      const angle = phase + i * turn / count;
      const radial = speed * (0.62 + (i % 5) * 0.095);
      this.sparks.spawn(x, y, z, color, 0.44 + (i % 4) * 0.045, 0.13 + (i % 3) * 0.045, motion,
        Math.cos(angle) * radial, 2.8 + (i % 6) * 0.56, Math.sin(angle) * radial);
    }
  }

  update(dt: number, reducedMotion: boolean): void {
    if (this.disposed || !Number.isFinite(dt) || dt < 0) return;
    this.reducedMotion = reducedMotion;
    const motion = reducedMotion ? 0.48 : 1;
    const durationScale = reducedMotion ? 0.58 : 1;
    this.rings.update(dt, motion, durationScale);
    this.cores.update(dt, motion, durationScale);
    this.sparks.update(dt, motion, durationScale);
    this.columns.update(dt, motion, durationScale);
  }

  clear(): void {
    this.rings.clear();
    this.cores.clear();
    this.sparks.clear();
    this.columns.clear();
    this.sparkPhase = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.rings.dispose();
    this.cores.dispose();
    this.sparks.dispose();
    this.columns.dispose();
    this.material.dispose();
  }
}
