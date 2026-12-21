import * as THREE from 'three';

// V increases in the direction of travel, even past the start of the next lap.
export function roadUV(length: number, station: number, offset: number): [number, number] {
  return [offset / 5 + 0.5, station / length * Math.max(1, Math.round(length / 5))];
}

export function terrainUV(geometry: THREE.BufferGeometry, planeXY = false): void {
  const p = geometry.getAttribute('position');
  const uv = new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 9, (planeXY ? -p.getY(i) : p.getZ(i)) / 9);
  geometry.setAttribute('uv', uv);
}
