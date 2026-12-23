// @vitest-environment node
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { KART_CLASSES } from '../sim/kartClasses';
import { FRONT_WHEEL_INDICES } from './kartDetail';
import { buildKartModel, updateKartModelMotion } from './kartModel';

const color = 0xf34c28;

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => { if (object instanceof THREE.Mesh) meshes.push(object); });
  return meshes;
}

function dimensions(root: THREE.Object3D): THREE.Vector3 {
  return new THREE.Box3().setFromObject(root, true).getSize(new THREE.Vector3());
}

describe('buildKartModel', () => {
  it.each(KART_CLASSES)('preserves wheel axes and ghost clone indices for %s without a DOM', (kartClass) => {
    expect(typeof document).toBe('undefined');
    const { root, body, wheels, paint } = buildKartModel({ color, kartClass });
    expect(root.rotation.order).toBe('YXZ');
    expect(body.parent).toBe(root);
    expect(paint.map).toBeNull();
    expect(paint.color.getHex()).toBe(color);
    expect(wheels).toHaveLength(4);
    const clone = body.clone();
    wheels.forEach((wheel, index) => {
      expect(wheel.parent).toBe(body);
      expect((wheel.material as THREE.MeshStandardMaterial).map).toBeNull();
      expect(Math.sign(wheel.position.z)).toBe(FRONT_WHEEL_INDICES.some((front) => front === index) ? 1 : -1);
      expect(Math.sign(wheel.position.x)).toBe(index < 2 ? -1 : 1);
      expect(wheel.rotation.order).toBe('YXZ');
      expect(wheel.rotation.z).toBe(Math.PI / 2);
      const clonedWheel = clone.children[body.children.indexOf(wheel)];
      expect(clonedWheel).toBeInstanceOf(THREE.Mesh);
      expect(clonedWheel).not.toBe(wheel);
      expect(clonedWheel?.position.equals(wheel.position)).toBe(true);
    });
  });

  it('shares a single tread atlas across player and compact tires', () => {
    const createRadialGradient = vi.fn(() => ({ addColorStop() {} }));
    const ctx = { fillRect() {}, strokeRect() {}, fillText() {}, createRadialGradient };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    try {
      const wheels = [false, true].flatMap(compact => buildKartModel({ color, compact }).wheels);
      const maps = wheels.map(wheel => (wheel.material as THREE.MeshStandardMaterial).map);
      expect(new Set(maps).size).toBe(1);
      expect(maps[0]).toBeInstanceOf(THREE.CanvasTexture);
      expect(maps[0]!.image).toMatchObject({ width: 128, height: 128 });
      expect(createRadialGradient).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(KART_CLASSES)('clears the swept front tires and keeps one low shadow batch for %s', kartClass => {
    for (const compact of [false, true]) {
      const { body, paint } = buildKartModel({ color, kartClass, compact });
      const meshes = meshesOf(body);
      expect(meshes).toHaveLength(compact ? 12 : 16);
      const casters = meshes.filter(mesh => mesh.castShadow);
      expect(casters).toHaveLength(1);
      const floor = new THREE.Box3().setFromObject(casters[0]!, true).min.y;
      expect(floor).toBeGreaterThanOrEqual(0.06);
      expect(floor).toBeLessThanOrEqual(0.12);

      // Inspect the outer blade, end plates and lower lip, excluding the central nose.
      const sweptFront = 0.94 + Math.hypot(0.42, 0.175);
      for (const mesh of [casters[0]!, meshes.find(m => m.material === paint)!]) {
        const pos = mesh.geometry.getAttribute('position');
        let nearest = Infinity;
        for (let i = 0; i < pos.count; i++) {
          if (Math.abs(pos.getX(i)) > 0.8 && pos.getZ(i) > 0.94) nearest = Math.min(nearest, pos.getZ(i));
        }
        expect(Number.isFinite(nearest)).toBe(true);
        expect(nearest).toBeGreaterThan(sweptFront + 0.06);
      }
    }
  });

  it('changes the silhouette of every class, including a thicker rear pair for accel', () => {
    const models = KART_CLASSES.map((kartClass) => buildKartModel({ color, kartClass }));
    const boxes = models.map(({ root }) => dimensions(root));
    boxes.forEach((box, index) => {
      for (const other of boxes.slice(index + 1)) expect(box.distanceTo(other)).toBeGreaterThan(0.08);
    });
    const accel = models[KART_CLASSES.indexOf('accel')]!;
    const rear = dimensions(accel.wheels[0]!);
    const front = dimensions(accel.wheels[1]!);
    expect(rear.x).toBeGreaterThan(front.x + 0.1);
    expect(rear.y).toBeGreaterThan(front.y + 0.1);
  });

  it.each(KART_CLASSES)('batches static geometry and uses single-material meshes for %s', (kartClass) => {
    const { body, paint } = buildKartModel({ color, kartClass });
    const meshes = meshesOf(body);
    expect(meshes.length).toBeLessThanOrEqual(16);
    const painted = body.children.filter((child) => child instanceof THREE.Mesh && child.material === paint);
    expect(painted).toHaveLength(1);
    const batch = (painted[0] as THREE.Mesh).geometry;
    expect(batch.index).toBeNull();
    expect(batch.getAttribute('position').count).toBeGreaterThan(300);
    for (const mesh of meshes) {
      expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      const geometry = mesh.geometry;
      for (const attribute of ['normal', 'uv']) {
        expect(geometry.getAttribute(attribute).count).toBe(geometry.getAttribute('position').count);
      }
    }
  });

  it('falls back to the balanced silhouette for a missing or non-finite class', () => {
    const expected = dimensions(buildKartModel({ color, kartClass: 'balanced' }).root);
    for (const invalid of [undefined, Number.NaN]) {
      const options = { color, kartClass: invalid } as Parameters<typeof buildKartModel>[0];
      expect(dimensions(buildKartModel(options).root).equals(expected)).toBe(true);
    }
  });
});

const neutral = { steer: 0, speed: 20, braking: false, drifting: false, boosting: false, reducedMotion: false };

describe('updateKartModelMotion', () => {
  it.each(['braking', 'drifting'] as const)('lights the tail while %s and restores the idle glow', (state) => {
    const parts = buildKartModel({ color });
    updateKartModelMotion(parts, { ...neutral, [state]: true });
    expect(parts.tailLight.emissiveIntensity).toBe(1.6);
    expect(parts.exhaustCore.emissiveIntensity).toBe(0.1);
    updateKartModelMotion(parts, neutral);
    expect(parts.tailLight.emissiveIntensity).toBe(0.25);
  });

  it('lights the exhaust only while boosting, even with reduced motion', () => {
    const parts = buildKartModel({ color });
    updateKartModelMotion(parts, { ...neutral, boosting: true, reducedMotion: true });
    expect(parts.exhaustCore.emissiveIntensity).toBe(2.2);
    expect(parts.tailLight.emissiveIntensity).toBe(0.25);
    updateKartModelMotion(parts, neutral);
    expect(parts.exhaustCore.emissiveIntensity).toBe(0.1);
  });

  it.each([0.65, -0.65])('animates the head and steering wheel for steer %s', (steer) => {
    const parts = buildKartModel({ color });
    updateKartModelMotion(parts, { ...neutral, steer });
    expect(parts.driverHead.rotation.z * steer).toBeLessThan(0);
    expect(parts.driverHead.rotation.y * steer).toBeGreaterThan(0);
    expect(parts.steeringWheel.rotation.z * steer).toBeLessThan(0);
  });

  it.each([
    { steer: 1, reducedMotion: true }, { steer: Number.NaN }, { steer: undefined },
  ])('resets the steering pose for %j', (state) => {
    const parts = buildKartModel({ color });
    updateKartModelMotion(parts, { ...neutral, steer: 1 });
    updateKartModelMotion(parts, { ...neutral, ...state });
    expect(parts.driverHead.rotation.z).toBe(0);
    expect(parts.driverHead.rotation.y).toBe(0);
    expect(parts.steeringWheel.rotation.z).toBe(0);
  });
});

it('keeps the same batches and triangle counts for two digits and custom rim accents', () => {
  const fillText = vi.fn();
  const ctx = { fillRect() {}, strokeRect() {}, fillText, font: '' };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  try {
    const stock = buildKartModel({ color });
    expect(fillText).toHaveBeenLastCalledWith('1', 256, 262);
    const custom = buildKartModel({ color, number: 99, rimColor: 0x4ceeff });
    expect(fillText).toHaveBeenLastCalledWith('99', 256, 262);
    const counts = (root: THREE.Object3D) => meshesOf(root).map(({ geometry }) =>
      geometry.index?.count ?? geometry.getAttribute('position').count);
    expect(counts(custom.body)).toEqual(counts(stock.body));
    const rim = new THREE.Color(0x4ceeff);
    for (const wheel of custom.wheels) {
      const colors = (wheel.children[0] as THREE.Mesh).geometry.getAttribute('color');
      const accent = Array.from({ length: colors.count }, (_, i) => i).some(i =>
        new THREE.Color().fromBufferAttribute(colors, i).getHex() === rim.getHex());
      expect(accent).toBe(true);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
