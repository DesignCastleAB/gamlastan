import * as THREE from "three";
import { BloomEffect, Effect, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode } from "postprocessing";
import { N8AOPostPass } from "n8ao";
import type { Quality } from "../core/quality";
import { world } from "./uniforms";

/**
 * Exposure before tone mapping. The composer's neutral tone mapping never
 * reads `renderer.toneMappingExposure`, so without this the sky's night lift
 * (render/sky.ts) would do nothing on med and high. The renderer's exposure
 * is tuned for its own tone mapping (the `low` path); the chain's is twice it,
 * which keeps the two presets looking alike.
 */
class ExposureEffect extends Effect {
  constructor() {
    super("Exposure", "uniform float exposure; void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) { outputColor = vec4(inputColor.rgb * exposure, inputColor.a); }", {
      uniforms: new Map([["exposure", new THREE.Uniform(1)]]),
    });
  }
  set exposure(v: number) {
    this.uniforms.get("exposure")!.value = v;
  }
}

/**
 * The post chain: ambient occlusion → bloom →
 * antialiasing → tone mapping, in one composer, sized by the quality preset.
 *
 * On `low` there is no composer at all: the renderer draws straight to the
 * screen with its own tone mapping and MSAA, which is the cheapest frame there
 * is. Two deviations from the plan's table, both because `postprocessing` has
 * no such pass: SMAA stands in for TAA, and the water does its own reflection
 * (render/water.ts) instead of screen-space reflections.
 */
export class Pipeline {
  private readonly exposure: ExposureEffect | null = null;
  private readonly composer: EffectComposer | null;
  private readonly ao: N8AOPostPass | null = null;
  readonly bloom: BloomEffect | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    q: Quality,
  ) {
    if (!q.post) {
      this.composer = null;
      return;
    }
    renderer.toneMapping = THREE.NoToneMapping;
    const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    composer.addPass(new RenderPass(scene, camera));
    if (q.ao) {
      const size = new THREE.Vector2();
      renderer.getSize(size);
      const ao = new N8AOPostPass(scene, camera, size.x, size.y);
      ao.configuration.aoRadius = 3.5;
      ao.configuration.distanceFalloff = 1.5;
      // 2.2 crushed every corner and doorway to black; the sky light has to survive the occlusion
      ao.configuration.intensity = 1.4;
      ao.configuration.halfRes = q.aoHalfRes;
      ao.configuration.gammaCorrection = false;
      // N8AO finds a transparent material in the scene (the clouds, the car's glass) and turns
      // "transparency aware" on by itself: two more renders of the scene every frame, each transparent
      // thing drawn again so the occlusion can skip what lies behind glass. Nothing here needs it —
      // the clouds have only sky behind them, and the car's glass and clear coat sit on its own body —
      // and it cost a draw per transparent mesh and two scene traversals a frame. Setting it outright
      // also stops the auto-detection.
      (ao.configuration as typeof ao.configuration & { transparencyAware: boolean }).transparencyAware = false;
      ao.setQualityMode(q.aoQuality);
      composer.addPass(ao);
      this.ao = ao;
    }
    // the threshold sits above a sunlit wall by day and drops at night (render) so the lanterns and the lit windows halo
    this.bloom = new BloomEffect({ luminanceThreshold: 0.92, luminanceSmoothing: 0.15, mipmapBlur: true, intensity: 0.8, radius: 0.7, levels: q.bloomLevels });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
    this.exposure = new ExposureEffect();
    composer.addPass(new EffectPass(camera, this.bloom, new SMAAEffect({ preset: SMAAPreset.HIGH }), this.exposure, tone));
    this.composer = composer;
  }

  render(dtMs: number) {
    if (this.exposure) this.exposure.exposure = this.renderer.toneMappingExposure * 2;
    if (this.bloom) this.bloom.luminanceMaterial.threshold = 0.92 - 0.22 * world.uLamp.value;
    if (this.composer) this.composer.render(dtMs / 1000);
    else this.renderer.render(this.scene, this.camera);
  }

  setSize(w: number, h: number) {
    this.composer?.setSize(w, h);
  }

  dispose() {
    this.composer?.dispose();
  }
}
