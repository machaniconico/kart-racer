import * as THREE from 'three';
import type { CourseTheme } from './CourseTheme';
import { courseSky, skyPreset } from './courseSky';

// Only the returned target survives setup. Never share it across renderer handoffs.
export function courseLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene, theme: CourseTheme) {
  if (typeof renderer.getRenderTarget !== 'function') return null;
  const preset = skyPreset(theme);
  const daylight = preset === 'day' || preset === 'dusk';
  const bake = new THREE.Scene();
  const dome = courseSky(theme, true);
  bake.add(dome);
  let generator: THREE.PMREMGenerator | undefined;
  const previous = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace();
  const level = renderer.getActiveMipmapLevel();
  // fromScene binds its output during all six cube faces. If a later pass
  // fails, generator.dispose() only frees the internal ping-pong target.
  let output: THREE.WebGLRenderTarget | null = null;
  bake.onBeforeRender = () => { output = renderer.getRenderTarget(); };
  const mapping = renderer.toneMapping;
  const autoClear = renderer.autoClear;
  const xr = renderer.xr.enabled;
  try {
    generator = new THREE.PMREMGenerator(renderer);
    const target = generator.fromScene(bake, 0, 0.1, 20, { size: 256 });
    scene.environment = target.texture;
    scene.environmentIntensity = theme.lighting.environmentIntensity ?? (daylight ? 0.36 : 0.65);
    return target;
  } catch (error) {
    const interrupted = output ?? renderer.getRenderTarget();
    if (interrupted && interrupted !== previous) interrupted.dispose();
    throw error;
  } finally {
    renderer.setRenderTarget(previous, face, level);
    renderer.autoClear = autoClear;
    renderer.xr.enabled = xr;
    renderer.toneMapping = mapping;
    generator?.dispose();
    dome.geometry.dispose();
    dome.material.dispose();
    bake.clear();
  }
}

export function configureOutput(renderer: THREE.WebGLRenderer, theme: CourseTheme) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = theme.lighting.exposure ?? (skyPreset(theme) === 'day' ? 1.08 : 1.13);
}
