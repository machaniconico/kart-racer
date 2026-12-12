import * as THREE from 'three';
import type { RaceEvent } from '../sim/types';

const STORM_FLASH = Object.freeze({ color: '#c1e7ff', intensity: 0.42 });
const HIT_FLASH = Object.freeze({ color: '#ff6545', intensity: 0.3 });
const AURA_FLASH = Object.freeze({ color: '#ff5ce6', intensity: 0.24 });
const CYAN_FLASH = Object.freeze({ color: '#65e5ff', intensity: 0.22 });
const GOLD_FLASH = Object.freeze({ color: '#ffd65c', intensity: 0.18 });
const BLOCK_FLASH = Object.freeze({ color: '#4dffb8', intensity: 0.16 });
const USE_FLASH = Object.freeze({ color: '#ffe45e', intensity: 0.16 });

/**
 * HUD priority is independent of event order: storm > hit > aura_start > block > strong boost > use.
 * Only the local kart's events flash, except the global lightning `storm`. The caller drops the
 * flash entirely under prefers-reduced-motion (GameUI.flashScreen).
 */
export function itemScreenFlash(events: readonly RaceEvent[], localKartId: number): { color: string; intensity: number } | null {
  let hit = false;
  let aura = false;
  let block = false;
  let use = false;
  let boost = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.type === 'storm') return STORM_FLASH;
    if (event.kartId !== localKartId) continue;
    if (event.type === 'hit') hit = true;
    else if (event.type === 'aura_start') aura = true;
    else if (event.type === 'block') block = true;
    else if (event.type === 'use') use = true;
    const value = event.value !== undefined && Number.isFinite(event.value) ? event.value : 0;
    if (event.type === 'boost' && value > boost) boost = value;
  }
  if (hit) return HIT_FLASH;
  if (aura) return AURA_FLASH;
  if (block) return BLOCK_FLASH;
  if (boost >= 3) return CYAN_FLASH;
  if (boost >= 2) return GOLD_FLASH;
  return use ? USE_FLASH : null;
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
  const radius = (0.6 + (1 - (1 - t) ** 3) * slot.radius) * motion;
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

// Reused scratch objects keep per-frame column composition allocation-free.
const UP = new THREE.Vector3(0, 1, 0);
const columnQuaternion = new THREE.Quaternion();
const columnPosition = new THREE.Vector3();
const columnScale = new THREE.Vector3();

/** Columns store height in `radius`, yaw in `vx` and base thickness in `vy`. */
const drawColumn: DrawBurst = (slot, t, motion, matrix) => {
  const height = slot.radius * motion;
  const width = slot.vy * (1 - 0.75 * t) * motion;
  columnQuaternion.setFromAxisAngle(UP, slot.vx);
  matrix.compose(columnPosition.set(slot.x, slot.y + height / 2, slot.z), columnQuaternion, columnScale.set(width, height, width));
  return (1 - t) ** 2;
};

/** Blend toward white for the hot highlight layered over each tinted layer. */
const whiten = (color: number, amount = 0.72): number => {
  const mix = (shift: number) => {
    const channel = (color >> shift) & 255;
    return Math.round(channel + (255 - channel) * amount);
  };
  return (mix(16) << 16) | (mix(8) << 8) | mix(0);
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
    this.rings = new BurstPool(parent, new THREE.RingGeometry(0.58, 1, 40).rotateX(-Math.PI / 2), this.material, 40, drawRing);
    this.cores = new BurstPool(parent, new THREE.IcosahedronGeometry(1, 1), this.material, 24, drawCore);
    this.sparks = new BurstPool(parent, new THREE.OctahedronGeometry(1), this.material, 256, drawSpark);
    const lightning = new THREE.CylinderGeometry(0.19, 0.31, 1, 5, 6);
    const vertices = lightning.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      // Offset each horizontal slice so the silhouette reads as a jagged bolt.
      const level = Math.round((vertices.getY(i) + 0.5) * 6);
      if (level > 0 && level < 6) vertices.setX(i, vertices.getX(i) + (level % 2 ? 0.32 : -0.26));
    }
    this.columns = new BurstPool(parent, lightning, this.material, 36, drawColumn);
  }

  spawn(kind: BurstKind, x: number, y: number, z: number, color?: number): void {
    if (this.disposed || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const motion = this.reducedMotion ? 0.48 : 1;
    switch (kind) {
      case 'explosion': {
        const tint = color ?? 0xff773d;
        const hot = whiten(tint);
        this.rings.spawn(x, y + 0.08, z, tint, 0.55, 8.5, motion);
        this.rings.spawn(x, y + 0.12, z, hot, 0.4, 5.4, motion);
        this.cores.spawn(x, y, z, tint, 0.4, 3.6, motion);
        this.cores.spawn(x, y, z, hot, 0.26, 2, motion);
        this.scatter(x, y, z, tint, 40, 12.5, motion);
        break;
      }
      case 'hit': {
        const tint = color ?? 0xff543c;
        this.rings.spawn(x, y, z, tint, 0.4, 4.4, motion);
        this.rings.spawn(x, y + 0.05, z, whiten(tint), 0.3, 2.7, motion);
        this.cores.spawn(x, y, z, tint, 0.3, 1.9, motion);
        this.scatter(x, y, z, tint, 24, 9, motion);
        break;
      }
      case 'zap': {
        const tint = color ?? 0xc1e7ff;
        const hot = whiten(tint, 0.85);
        // Three thick bolts of different height/thickness, spread around the target and yawed apart.
        this.column(x, y, z, tint, 0.4, 13, 0, 3.4, motion);
        this.column(x + 1.15, y, z + 0.5, hot, 0.36, 12, 2.1, 2.7, motion);
        this.column(x - 0.9, y, z - 0.85, tint, 0.38, 14, 4.2, 2.3, motion);
        this.rings.spawn(x, y + 0.08, z, tint, 0.4, 5.6, motion);
        this.rings.spawn(x, y + 0.12, z, hot, 0.3, 3.4, motion);
        this.cores.spawn(x, y + 0.5, z, hot, 0.26, 1.6, motion);
        this.scatter(x, y, z, tint, 24, 9.5, motion);
        break;
      }
      case 'shield': {
        const tint = color ?? 0x60ffb5;
        this.rings.spawn(x, y, z, tint, 0.48, 5, motion);
        this.rings.spawn(x, y + 0.05, z, whiten(tint), 0.36, 3.1, motion);
        this.cores.spawn(x, y, z, tint, 0.38, 1.7, motion);
        this.column(x, y - 0.7, z, tint, 0.5, 8, 0.6, 1.5, motion);
        this.scatter(x, y, z, tint, 22, 6, motion);
        break;
      }
      case 'boost': {
        const tint = color ?? 0xffc641;
        // Sonic-boom pair: a wide shock ring chased by a white-hot one, plus a flash at the exhaust.
        this.rings.spawn(x, y, z, tint, 0.42, 5, motion);
        this.rings.spawn(x, y + 0.05, z, whiten(tint), 0.32, 3, motion);
        this.cores.spawn(x, y, z, whiten(tint, 0.55), 0.3, 1.7, motion);
        this.scatter(x, y, z, tint, 28, 12, motion);
        break;
      }
      case 'use': {
        const tint = color ?? 0xffe45e;
        this.rings.spawn(x, y, z, tint, 0.55, 5.6, motion);
        this.rings.spawn(x, y + 0.05, z, whiten(tint), 0.4, 3.5, motion);
        this.cores.spawn(x, y, z, whiten(tint, 0.5), 0.34, 2, motion);
        this.column(x, y - 0.75, z, tint, 0.55, 9.5, 1.3, 1.7, motion);
        this.scatter(x, y, z, tint, 28, 8, motion);
        break;
      }
    }
  }

  private column(x: number, y: number, z: number, color: number, duration: number, height: number, yaw: number,
    thickness: number, motion: number): void {
    this.columns.spawn(x, y, z, color, duration, height, motion, yaw, thickness, 0);
  }

  /** Large fast sparks (0.22-0.34) thrown in a golden-angle fan so overlapping bursts don't align. */
  private scatter(x: number, y: number, z: number, color: number, count: number, speed: number, motion: number): void {
    const turn = Math.PI * 2;
    const phase = this.sparkPhase;
    this.sparkPhase = (phase + 2.399963) % turn;
    for (let i = 0; i < count; i++) {
      const angle = phase + i * turn / count;
      const radial = speed * (0.62 + (i % 5) * 0.095);
      this.sparks.spawn(x, y, z, color, 0.46 + (i % 4) * 0.04, 0.22 + (i % 4) * 0.04, motion,
        Math.cos(angle) * radial, 3.4 + (i % 6) * 0.62, Math.sin(angle) * radial);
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
