import * as THREE from "three";
import { BloomEffect, Effect, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode } from "postprocessing";
import { N8AOPostPass } from "n8ao";
import type { Quality } from "../core/quality";
import { GradeEffect, lookFor } from "./grade";
import type { Shadows } from "./shadows";
import type { SkySystem } from "./sky";
import { world } from "./uniforms";
import { VolumetricPass } from "./volumetric";

/** the light past which a pixel blooms, by day and with the lamps lit: sunlit white plaster gives about 1.8 */
const BLOOM_DAY = 2.3;
const BLOOM_NIGHT = 0.72;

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
 * The post chain: ambient occlusion → light in the air (render/volumetric.ts)
 * → bloom → antialiasing → tone mapping → the colour grade (render/grade.ts),
 * in one composer, sized by the quality preset.
 *
 * On `low` there is no composer at all: the renderer draws straight to the
 * screen with its own tone mapping and MSAA, which is the cheapest frame there
 * is. Two deviations from the plan's table, both because `postprocessing` has
 * no such pass: SMAA stands in for TAA, and the water does its own reflection
 * (render/mirror.ts, a planar one) instead of screen-space reflections.
 */
export class Pipeline {
  private readonly exposure: ExposureEffect | null = null;
  private readonly composer: EffectComposer | null;
  private readonly ao: N8AOPostPass | null = null;
  readonly bloom: BloomEffect | null = null;
  readonly air: VolumetricPass | null = null;
  private readonly grade: GradeEffect | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    q: Quality,
    private readonly sky: SkySystem,
    shadows: Shadows,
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
    if (q.volumetric > 0 && shadows.csm) {
      this.air = new VolumetricPass(camera, shadows, { direction: sky.lightDirection, color: sky.sun.color, strength: () => sky.sun.intensity }, q.volumetric);
      composer.addPass(this.air);
    }
    // what glows blooms and what is merely lit does not: the threshold is in light, not in screen white, and sits
    // over the brightest sunlit plaster by day; at night (render) it drops under the lanterns and the lit windows
    this.bloom = new BloomEffect({ luminanceThreshold: BLOOM_DAY, luminanceSmoothing: 0.25, mipmapBlur: true, intensity: 0.8, radius: 0.7, levels: q.bloomLevels });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
    this.exposure = new ExposureEffect();
    if (q.grade) this.grade = new GradeEffect();
    composer.addPass(new EffectPass(camera, this.bloom, new SMAAEffect({ preset: SMAAPreset.HIGH }), this.exposure, tone, ...(this.grade ? [this.grade] : [])));
    this.composer = composer;
  }

  render(dtMs: number) {
    if (this.exposure) this.exposure.exposure = this.renderer.toneMappingExposure * 2;
    if (this.bloom) this.bloom.luminanceMaterial.threshold = THREE.MathUtils.lerp(BLOOM_DAY, BLOOM_NIGHT, world.uLamp.value);
    if (this.air) this.air.mist = this.sky.mist;
    this.grade?.set(lookFor({ golden: this.sky.golden, night: world.uLamp.value, overcast: this.sky.overcast, snow: world.uSnow.value }));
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
