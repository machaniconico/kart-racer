import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Each batch has the same non-interleaved, non-indexed attributes and one material. */
export function bake(parts: THREE.BufferGeometry[], material: THREE.MeshStandardMaterial) {
  return new THREE.Mesh(bakeGeometry(parts), material);
}

export function bakeGeometry(parts: THREE.BufferGeometry[]) {
  if (parts.length === 0) throw new Error('Incompatible geometry batch');
  const inputs = parts.map((part) => {
    const geometry = part.index ? part.toNonIndexed() : part;
    if (geometry !== part) part.dispose();
    if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
    if (!geometry.hasAttribute('uv')) {
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 2), 2));
    }
    return geometry;
  });
  const merged = mergeGeometries(inputs);
  inputs.forEach((geometry) => geometry.dispose());
  if (!merged) throw new Error('Incompatible geometry batch');
  return merged;
}

export function tint(geometry: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const rgb = new THREE.Color(color);
  const values = new Float32Array(geometry.getAttribute('position').count * 3);
  for (let i = 0; i < values.length; i += 3) rgb.toArray(values, i);
  geometry.setAttribute('color', new THREE.BufferAttribute(values, 3));
  return geometry;
}
