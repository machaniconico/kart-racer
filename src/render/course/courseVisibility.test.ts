import * as THREE from 'three';
import { expect, it } from 'vitest';
import { courseVisibility } from './courseVisibility';
import { disposeObjectTree } from './buildCourse';

it('restores instances and paired colors across camera cuts, distance changes and fog', () => {
  const group = new THREE.Group();
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 16);
  mesh.name = 'curbs';
  group.add(mesh);
  for (let i = 0; i < 16; i++) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, 50 * i - 125));
    mesh.setColorAt(i, new THREE.Color().setScalar(i / 16));
  }
  const update = courseVisibility(group, new THREE.DirectionalLight(), 150);
  const far = group.getObjectByName('distant:curbs') as THREE.InstancedMesh;
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 650);
  const color = new THREE.Color();
  for (const z of [0, 300, 0]) {
    camera.position.z = z;
    camera.updateMatrixWorld();
    update(camera);
    expect(mesh.count).toBe(2);
    expect(far.count).toBe(1);
    far.getColorAt(0, color);
    expect(color.r).toBe(z / 50 / 16);
    mesh.getColorAt(0, color);
    expect(color.r).toBe((z / 50 + 1) / 16);
  }
  disposeObjectTree(group);
});

it('uploads only populated prefixes and leaves an empty distant batch clean', () => {
  const group = new THREE.Group();
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 16);
  mesh.name = 'curbs';
  group.add(mesh);
  for (let i = 0; i < 16; i++) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, i < 2 ? -35 : i === 2 ? -110 : 20));
    mesh.setColorAt(i, new THREE.Color());
  }
  const update = courseVisibility(group, new THREE.DirectionalLight(), 150);
  const far = group.getObjectByName('distant:curbs') as THREE.InstancedMesh;
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 650);
  try {
    update(camera);
    expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 32 }]);
    expect(mesh.instanceColor!.updateRanges).toEqual([{ start: 0, count: 6 }]);
    expect(far.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
    expect(far.instanceColor!.updateRanges).toEqual([{ start: 0, count: 3 }]);

    camera.position.z = -40;
    camera.updateMatrixWorld();
    update(camera);
    expect(far.count).toBe(0);
    const version = far.instanceMatrix.version;
    update(camera);
    expect(far.instanceMatrix.version).toBe(version);
  } finally {
    disposeObjectTree(group);
  }
});
