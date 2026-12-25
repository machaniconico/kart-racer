import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

function supportsHDR(renderer: THREE.WebGLRenderer) {
  if (!renderer.getRenderTarget || !renderer.getContext || !renderer.capabilities?.isWebGL2) return false;
  const gl = renderer.getContext();
  return !!(gl?.getExtension?.('EXT_color_buffer_float') || gl?.getExtension?.('EXT_color_buffer_half_float'));
}

// Each fullscreen draw resets renderer.info. Preserve main-pass diagnostics when
// autoReset is on. With autoReset off, measureFullFrame counts every pass.
class ScenePass extends RenderPass {
  calls = 0;
  triangles = 0;
  override render(...args: Parameters<RenderPass['render']>) {
    super.render(...args);
    const stats = args[0].info.render;
    this.calls = stats.calls;
    this.triangles = stats.triangles;
  }
}

export class PostProcessPipeline {
  private readonly composer?: EffectComposer;
  private readonly main?: ScenePass;
  private readonly bloom?: UnrealBloomPass;
  private readonly output?: ShaderPass;
  private bloomEnabled = true;
  private warmed = false;
  private directWarmed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera, mobile: boolean) {
    if (mobile || !supportsHDR(renderer)) return;
    const composer = this.composer = new EffectComposer(renderer);
    this.main = new ScenePass(scene, camera);
    // Composer defaults to HalfFloatType. UnrealBloomPass halves its input dimensions internally.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.38, 0.44, 1.04);
    // Retain saturated hot reds and blues, but roll off near-white diffuse highlights.
    const filter = this.bloom.materialHighPassFilter;
    filter.fragmentShader = filter.fragmentShader.replace('luminance( texel.xyz )',
      'mix(luminance(texel.rgb), max(texel.r, max(texel.g, texel.b)), 0.55)');
    // Additive layers can stack many times at a pipe or spark origin.
    // Compress just the extracted energy, leaving the sharp HDR image intact.
    filter.fragmentShader = filter.fragmentShader.replace('mix( outputColor, texel, alpha )',
      'mix(outputColor, vec4(texel.rgb / (1. + 0.24 * luminance(texel.rgb)), texel.a), alpha)');
    filter.uniforms.smoothWidth.value = 0.24;
    this.output = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, boost: { value: 0 }, impact: { value: 0 } },
      vertexShader: `varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: `varying vec2 vUv;
        uniform sampler2D tDiffuse;
        uniform float boost, impact;
        void main() {
          vec2 d = vUv - 0.5;
          float edge = smoothstep(0.035, 0.48, dot(d,d));
          vec3 rgb = texture2D(tDiffuse, vUv).rgb;
          if (impact > 0. || boost > 0.) {
            vec2 shift = d * edge * (impact * 0.022 + boost * 0.0065);
            rgb.r = texture2D(tDiffuse, vUv + shift).r;
            rgb.b = texture2D(tDiffuse, vUv - shift).b;
          }
          float gain = 1.012 - edge * (0.065 + boost * 0.19);
          gl_FragColor = vec4(max(rgb * gain - 0.002, 0.), 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    composer.addPass(this.main);
    composer.addPass(this.bloom);
    composer.addPass(this.output);
  }

  get enabled() { return this.bloomEnabled && !!this.composer; }

  setBloomEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
  }

  resize(width: number, height: number, scale = 1) {
    if (!this.composer) return;
    const w = Math.max(1, scale === 1 ? width : Math.round(width * scale));
    const h = Math.max(1, scale === 1 ? height : Math.round(height * scale));
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    this.bloom?.setSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  }

  render(dt: number, boost: number, impact: number, reduced: boolean) {
    const { renderer, scene, camera } = this;
    const composer = this.enabled ? this.composer : undefined;
    if (composer ? this.warmed : this.directWarmed) {
      this.draw(composer, dt, boost, impact, reduced);
      return;
    }
    const restore: (() => void)[] = [];
    try {
      // Include hidden, empty and off-camera batches with the same output
      // color space and tone mapping as the actual race render.
      const previous = renderer.getRenderTarget?.();
      try {
        if (composer) renderer.setRenderTarget(composer.readBuffer);
        renderer.compile?.(scene, camera);
      } finally {
        if (composer) renderer.setRenderTarget(previous);
      }
      // compile() does not visit the shadow pass. Submit off-camera casters
      // once so later bridges and tunnels cannot introduce a depth variant.
      scene.traverseVisible(object => {
        if (!(object instanceof THREE.Mesh) || !object.castShadow) return;
        const { frustumCulled, onBeforeShadow } = object;
        object.frustumCulled = false;
        // Three reuses a depth material across textured and plain casters.
        // Refresh its program key even if the instancing flags didn't change.
        object.onBeforeShadow = function (...args) {
          onBeforeShadow.apply(this, args);
          args[5].needsUpdate = true;
        };
        restore.push(() => Object.assign(object, { frustumCulled, onBeforeShadow }));
      });
      this.draw(composer, dt, boost, impact, reduced);
      if (composer) this.warmed = true;
      else this.directWarmed = true;
    } finally {
      for (const reset of restore) reset();
    }
  }

  private draw(composer: EffectComposer | undefined, dt: number, boost: number, impact: number, reduced: boolean): void {
    const { renderer, scene, camera, main, output } = this;
    if (!composer || !main || !output) {
      renderer.render(scene, camera);
      return;
    }
    output.uniforms.boost.value = reduced ? 0 : boost;
    output.uniforms.impact.value = reduced ? 0 : impact;
    composer.render(dt);
    if (renderer.info.autoReset) {
      renderer.info.render.calls = main.calls;
      renderer.info.render.triangles = main.triangles;
    }
  }

  dispose() {
    this.main?.dispose();
    this.output?.dispose();
    // Three r180 omits the extraction material from UnrealBloomPass.dispose().
    this.bloom?.materialHighPassFilter.dispose();
    this.bloom?.dispose();
    this.composer?.dispose();
  }
}
