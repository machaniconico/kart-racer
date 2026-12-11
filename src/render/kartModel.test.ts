// @vitest-environment node
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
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
