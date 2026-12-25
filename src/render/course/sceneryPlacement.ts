import * as THREE from 'three';
import { projectToTrack, sampleTrack, type Track } from '../../sim';
import { widthAt } from '../../sim/corridor';
import { terrainHeight } from './buildCourse';
import { RoadIndex } from './roadIndex';
import { finish } from './sceneryGeometry';

/** Local X follows the road normal. Reserve the entire rotated footprint on both levels. */
export function anchors(
  track: Track,
  scene: THREE.Group,
  name: string,
  geometry: THREE.BufferGeometry,
  stations: number[],
  side: number,
  setback: number | ((index: number) => number),
  scale = 1,
  material: THREE.Material = finish(),
  yaw = 0,
  alternateSides = false
) {
  const mesh = new THREE.InstancedMesh(geometry, material, stations.length);
  const road = new RoadIndex(track);
  const pose = new THREE.Object3D();
  const vertices = geometry.getAttribute('position');
  let radius = 0;
  for (let i = 0; i < vertices.count; i++)
    radius = Math.max(radius, Math.hypot(vertices.getX(i), vertices.getZ(i)) * scale);
  mesh.name = name;
  mesh.count = 0;
  mesh.receiveShadow = true;
  for (const [i, station] of stations.entries()) {
    const p = sampleTrack(track, station);
    const gap = typeof setback === 'number' ? setback : setback(i);
    for (let attempt = 0; attempt < 24; attempt++) {
      const offset =
        (alternateSides && i % 2 ? -side : side) *
        (attempt % 2 ? -1 : 1) *
        (widthAt(track, station).wallHalfWidth + radius + gap + Math.floor(attempt / 2) * 6);
      const x = p.x + p.nx * offset,
        z = p.z + p.nz * offset;
      if (road.heightAt(x, z, false, radius + 2) !== undefined || road.heightAt(x, z, true, radius + 2) !== undefined)
        continue;
      pose.position.set(x, terrainHeight(track, projectToTrack(track, x, z)), z);
      pose.rotation.y = Math.atan2(p.tx, p.tz) + yaw;
      pose.scale.setScalar(scale);
      pose.updateMatrix();
      mesh.setMatrixAt(mesh.count++, pose.matrix);
      break;
    }
  }
  scene.add(mesh);
  return mesh;
}

/** Cover a road-aligned rectangle with overlapping disks. Testing the long axis
 * in sections keeps slim buildings close to the rail even on curved grids. */
export function besideGrid(
  track: Track,
  road: RoadIndex,
  station: number,
  side: number,
  depth: number,
  length: number,
  gap: number
) {
  const p = sampleTrack(track, station);
  const offset = side * (widthAt(track, station).wallHalfWidth + gap + depth / 2);
  const x = p.x + p.nx * offset,
    z = p.z + p.nz * offset;
  const n = Math.ceil(length / 2),
    radius = Math.hypot(depth / 2, length / (2 * n)) + 0.45;
  for (let i = 0; i < n; i++) {
    const d = length * ((i + 0.5) / n - 0.5);
    for (const deck of [false, true]) {
      if (road.heightAt(x + p.tx * d, z + p.tz * d, deck, radius) !== undefined) return;
    }
  }
  // Seat the front entrance on the uphill edge, not halfway into the bank.
  const front = (Math.sign(offset) * depth) / 2;
  const y = terrainHeight(track, projectToTrack(track, x - p.nx * front, z - p.nz * front));
  return new THREE.Matrix4().makeRotationY(Math.atan2(p.tx, p.tz) + (side < 0 ? Math.PI : 0)).setPosition(x, y, z);
}
