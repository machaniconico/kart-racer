import * as THREE from 'three';

export type Finish = 'facade' | 'asphalt' | 'shoulder' | 'ground' | 'dirt' | 'rock' | 'ice' | 'boost' | 'jump'
  | 'wood' | 'water' | 'sand' | 'concrete' | 'metal' | 'paint' | 'pit' | 'lava' | 'hazard' | 'spin';

const size = 256;
const tau = 2 * Math.PI;
const fract = (x: number) => x - Math.floor(x);
const byte = (x: number) => (255 * Math.min(1, Math.max(0, x)) + 0.5) | 0;
const index = (x: number, y: number) => (y & (size - 1)) * size + (x & (size - 1));

// All finishes use the same deterministic lattice and independent grain sequence.
const field = new Float32Array(size * size);
const grains = new Float32Array(field.length);
let seed = 797;
for (const layer of [field, grains]) {
  for (let i = 0; i < layer.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    layer[i] = seed / 4294967296 - (layer === grains ? 0.5 : 0);
  }
}

function encodeNormals(height: Float32Array, normal: Uint8Array) {
  for (let i = 0; i < height.length; i++) {
    const x = i % size, y = Math.floor(i / size);
    const dx = height[index(x - 1, y)] - height[index(x + 1, y)];
    const dy = height[index(x, y - 1)] - height[index(x, y + 1)];
    const scale = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
    const j = i * 4;
    normal[j] = 128 + dx * scale;
    normal[j + 1] = 128 + dy * scale;
    normal[j + 2] = 128 + scale;
    normal[j + 3] = 255;
  }
}

// Cache only immutable CPU pixels. GPU textures always belong to one course.
function generate(finish: Finish) {
  const height = new Float32Array(size * size);
  const color = new Uint8Array(height.length * 4);
  const normal = new Uint8Array(color.length);
  const packed = new Uint8Array(color.length);
  const needsBroad = ['facade', 'water', 'wood', 'sand', 'dirt', 'rock', 'ice', 'concrete', 'pit', 'lava'].includes(finish);
  const needsGrit = needsBroad || finish === 'shoulder' || finish === 'paint';
  // Periodic interpolated value noise at power-of-two cell sizes.
  function noise(x: number, y: number, step: number) {
    const a = x & -step, b = y & -step;
    const t = (x - a) / step;
    const top = THREE.MathUtils.lerp(field[index(a, b)], field[index(a + step, b)], t);
    const bottom = THREE.MathUtils.lerp(field[index(a, b + step)], field[index(a + step, b + step)], t);
    return THREE.MathUtils.lerp(top, bottom, (y - b) / step) - 0.5;
  }
  for (let i = 0; i < height.length; i++) {
    const x = i % size, y = Math.floor(i / size);
    const u = x / size, v = y / size;
    const grain = grains[i];
    const broad = needsBroad ? noise(x, y, 32) : 0;
    const grit = needsGrit ? noise(x, y, 4) : 0;
    let h = grain * 0.5, light = 0.96 + grain * 0.07, rough = 0.91 + grain * 0.16;
    switch (finish) {
      case 'facade': {
        const frame = x % 32 < 4 || y % 16 < 4;
        const occupied = field[index(x - x % 32, y - y % 16)] > 0.69;
        light = frame ? 0.12 : occupied ? 0.96 : 0.32 + broad * 0.23;
        rough = frame ? 1 : 0.48;
        h = frame ? 0.75 : 0;
        break;
      }
      case 'asphalt': {
        // V follows travel. Two polished wheel paths per five-metre repeat.
        const lateral = Math.abs(u - 0.5);
        const wear = 1 - THREE.MathUtils.smoothstep(Math.abs(lateral - 0.20), 0.006, 0.115);
        const edge = THREE.MathUtils.smoothstep(lateral, 0.40, 0.5);
        const aggregate = grain * 0.72 + (field[i] - 0.5) * 0.28;
        h = aggregate * 0.65;
        light = 0.91 + aggregate * 0.26 - wear * 0.062 - edge * 0.016;
        rough = 0.94 + aggregate * 0.12 - wear * 0.145;
        break;
      }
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
        // Stretch fine noise along the blades, with periodic bends across clumps.
        const blade = noise(dx * 4 + dy, dy, 4);
        const patch = noise(dx, dy, 32) * 0.13 + noise(dx, dy, 8) * 0.08;
        h = grain * 0.31 + blade * 0.67;
        light = Math.min(0.96, 0.86 + patch + h * 0.17);
        break;
      }
      case 'dirt': {
        const rut = Math.cos(tau * 2 * u + 0.18 * Math.sin(tau * v)) ** 10;
        h = grain * 0.68 + grit * 0.85 + (grain > 0.45 ? 0.55 : 0) - rut * 0.48;
        light = 0.85 + h * 0.23 + broad * 0.15;
        break;
      }
      case 'rock': {
        const strata = Math.cos(tau * (5 * v + 2 * u) + broad * 3);
        h = broad + grit * 0.8 + grain * 0.39 - Math.max(0, strata) ** 5 * 0.42;
        light = 0.84 + h * 0.41;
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
        h += grit * 0.32 - (grain < -0.46 ? 0.48 : 0);
        light = 0.89 + broad * 0.10 + h * 0.33;
        break;
      case 'pit':
      case 'lava':
        h = Math.abs(broad + grit * 0.35 + noise(x, y, 16) * 0.6);
        light = finish === 'lava' ? 0.15 + 0.85 * Math.exp(-h * 6) : 0.34 + 0.66 * Math.exp(-h * 8);
        break;
      case 'hazard':
        light = fract(6 * u + v) < 0.5 || y < 12 || y >= size - 12 ? 1 : 0.13;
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
    const j = i * 4;
    color[j] = color[j + 1] = color[j + 2] = byte(light);
    color[j + 3] = packed[j] = packed[j + 3] = 255;
    packed[j + 1] = byte(rough);
    packed[j + 2] = byte(0.94 + grain * 0.1);
  }

  encodeNormals(height, normal);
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
