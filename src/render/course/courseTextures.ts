import * as THREE from 'three';

export type Finish = 'facade' | 'asphalt' | 'shoulder' | 'ground' | 'dirt' | 'rock' | 'ice' | 'boost' | 'jump'
  | 'wood' | 'water' | 'sand' | 'concrete' | 'metal' | 'paint' | 'pit' | 'lava' | 'hazard' | 'spin';

const size = 128;
const tau = 2 * Math.PI;
const fract = (x: number) => x - Math.floor(x);
const byte = (x: number) => Math.round(255 * THREE.MathUtils.clamp(x, 0, 1));
const index = (x: number, y: number) => ((y + size) % size) * size + (x + size) % size;

// Cache only immutable CPU pixels. GPU textures always belong to one course.
function generate(finish: Finish) {
  const height = new Float32Array(size * size);
  const color = new Uint8Array(height.length * 4);
  const normal = new Uint8Array(color.length);
  const packed = new Uint8Array(color.length);
  let seed = 797;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const field = Float32Array.from(height, random);
  // Periodic interpolated value noise at power-of-two cell sizes.
  function noise(x: number, y: number, step: number) {
    const a = x - x % step, b = y - y % step;
    const row = (j: number) => THREE.MathUtils.lerp(field[index(a, j)], field[index(a + step, j)], (x - a) / step);
    return THREE.MathUtils.lerp(row(b), row(b + step), (y - b) / step) - 0.5;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = index(x, y), u = x / size, v = y / size;
    const grain = random() - 0.5, broad = noise(x, y, 32), grit = noise(x, y, 4);
    const wear = Math.cos(tau * 2 * u + 0.18 * Math.sin(tau * v));
    let h = grain * 0.5, light = 0.96 + grain * 0.07, rough = 0.91 + grain * 0.16;
    switch (finish) {
      case 'facade': {
        const frame = x % 16 < 2 || y % 8 < 2;
        const occupied = field[index(x - x % 16, y - y % 8)] > 0.69;
        light = frame ? 0.12 : occupied ? 0.96 : 0.32 + broad * 0.23;
        rough = frame ? 1 : 0.48;
        h = frame ? 0.75 : 0;
        break;
      }
      case 'asphalt':
        light = 0.92 + grain * 0.15 + grit * 0.08 - wear * 0.025;
        rough -= 0.07 * wear;
        break;
      case 'shoulder':
        h += grit * 1.4;
        light = 0.87 + h * 0.24;
        break;
      case 'water':
        h = 0.55 * Math.sin(tau * (4*v + u) + broad*6) + 0.18 * Math.cos(tau * (9*v-2*u) + grit);
        light = 0.85 + 0.16*h + 0.19*broad;
        rough = 0.58 + 0.21*h;
        break;
      case 'wood':
        h = Math.sin(tau*11*v + broad*4 + grit*0.9) * 0.3 + grain*0.6;
        light = 0.85 + 0.19*h + broad*0.17;
        break;
      case 'sand':
        h = Math.sin(tau*(6*v+u) + broad*3) * 0.44 + grain*0.3;
        light = 0.92 + 0.09*h + broad*0.14;
        break;
      case 'ground': {
        // Periodic displacement bends the lattice without introducing tile seams.
        const dx = x + size + 9 * Math.sin(tau * v) + 4 * Math.cos(tau * (u + 2 * v));
        const dy = y + size + 8 * Math.cos(tau * u) + 5 * Math.sin(tau * (2 * u - v));
        h += noise(dx, dy, 4) * 0.55;
        light = 0.89 + noise(dx, dy, 16) * 0.085 + h * 0.11 + noise(dx, dy, 8) * 0.065;
        break;
      }
      case 'dirt':
        h += grit + (grain > 0.45 ? 0.8 : 0) - Math.pow(wear, 10) * 0.5;
        light = 0.88 + h * 0.2 + broad * 0.14;
        break;
      case 'rock': {
        const strata = Math.cos(tau * (5 * v + 2 * u) + broad * 3);
        h = broad + grit * 0.8 + grain * 0.24 - Math.max(0, strata) ** 5 * 0.24;
        light = 0.88 + h * 0.38;
        rough += h * 0.12;
        break;
      }
      case 'ice': {
        const scratch = fract(9 * u + 2 * v + broad * 0.2) < 0.06;
        h = Math.abs(grit) + (scratch ? 0.4 : 0);
        rough = 0.42 + h;
        light = 0.92 + broad * 0.13 + h * 0.18;
        break;
      }
      case 'boost':
      case 'jump': {
        const stripe = fract(2 * v + 0.86 * Math.abs(u - 0.5));
        const lit = stripe < 0.34 || (finish === 'jump' && fract(4 * v) < 0.14);
        light = lit ? 1 : finish === 'jump' ? 0.21 : 0.52;
        h = lit ? 0.3 : 0;
        break;
      }
      case 'metal':
        light += (field[y] - 0.5) * 0.1;
        rough += (field[y] - 0.5) * 0.22;
        break;
      case 'paint':
        rough -= Math.abs(grit) * 0.45;
        break;
      case 'concrete':
        light = 0.91 + broad * 0.12 + grain * 0.1 - (grain < -0.46 ? 0.17 : 0);
        break;
      case 'pit':
      case 'lava':
        h = Math.abs(broad + grit * 0.35 + noise(x, y, 16) * 0.6);
        light = finish === 'lava' ? 0.15 + 0.85 * Math.exp(-h * 6) : 0.34 + 0.66 * Math.exp(-h * 8);
        break;
      case 'hazard':
        light = fract(6 * u + v) < 0.5 || y < 6 || y >= size - 6 ? 1 : 0.13;
        h = light * 0.35;
        break;
      case 'spin': {
        const r = Math.hypot(u - 0.5, v - 0.5) * 2;
        const angle = Math.atan2(v - 0.5, u - 0.5) / tau;
        const arrow = fract(angle * 12 + Math.abs(r - 0.65) * 2.3) < 0.35;
        light = r > 0.94 || Math.abs(r - 0.32) < 0.03 || (r > 0.41 && r < 0.89 && arrow) ? 1 : 0.29;
        h = light * 0.55 + Math.cos(r * tau * 20) * 0.08;
        break;
      }
    }
    height[i] = h;
    color.set([byte(light), byte(light), byte(light), 255], i * 4);
    packed.set([255, byte(rough), byte(0.94 + grain * 0.1), 255], i * 4);
  }
  const n = new THREE.Vector3();
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    n.set(height[index(x - 1, y)] - height[index(x + 1, y)],
      height[index(x, y - 1)] - height[index(x, y + 1)], 1).normalize();
    normal.set([byte(n.x * 0.5 + 0.5), byte(n.y * 0.5 + 0.5), byte(n.z * 0.5 + 0.5), 255], index(x, y) * 4);
  }
  return { color, normal, packed };
}

const pixels = new Map<Finish, ReturnType<typeof generate>>();
export function courseTextures(finish: Finish) {
  const data = pixels.get(finish) ?? generate(finish);
  pixels.set(finish, data);
  function tile(bytes: Uint8Array) {
    const texture = new THREE.DataTexture(bytes, size, size);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
  }
  const map = tile(data.color);
  map.colorSpace = THREE.SRGBColorSpace;
  const roughnessMap = tile(data.packed);
  return { map, normalMap: tile(data.normal), roughnessMap, metalnessMap: roughnessMap };
}
