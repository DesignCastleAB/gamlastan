import * as THREE from "three";
import { CSM } from "three/examples/jsm/csm/CSM.js";
import type { Quality } from "../core/quality";

/**
 * Cascaded shadows: a sharp cascade at the
 * figures, a coarse one for the whole island, and steps between, so a close
 * view gets crisp shadows without paying for a 16k map of the town.
 *
 * CSM brings its own directional lights; the sky tells it where the sun is and
 * how bright, every frame (`follow`). Every lit material must be set up for it
 * — `prepare(material)` does that and keeps the material's own shader hook (the
 * surface patterns, the people's rig) running after CSM's.
 */
export class Shadows {
  readonly csm: CSM | null;
  /** small casters that draw only into the cascades they can be seen in (`limit`) */
  private readonly limited: { at: THREE.Object3D; reach: number; casters: THREE.Object3D[] }[] = [];
  private readonly at = new THREE.Vector3();

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, quality: Quality) {
    if (!quality.shadows || quality.cascades < 2) {
      this.csm = null;
      return;
    }
    this.csm = new CSM({
      camera,
      parent: scene,
      cascades: quality.cascades,
      maxFar: quality.shadowFar,
      mode: "practical",
      shadowMapSize: quality.shadowMapSize,
      shadowBias: -0.0002,
      lightDirection: new THREE.Vector3(-1, -1, -1).normalize(),
      lightIntensity: 3,
      lightMargin: 120,
    });
    this.csm.fade = true;
    this.csm.lights.forEach((l, i) => {
      l.shadow.normalBias = 0.25;
      l.castShadow = true;
      // the renderer sets each cascade's camera up just before drawing into it: the moment to say who casts there
      const own = l.shadow.updateMatrices.bind(l.shadow);
      l.shadow.updateMatrices = (...args: Parameters<typeof own>) => {
        this.cascade(i);
        own(...args);
      };
    });
  }

  /**
   * Cast `casters`' shadows only into the cascades whose slice of the view
   * holds `at` give or take `reach` metres (the thing and the shadow it throws).
   *
   * Every cascade draws every caster its box takes in, and each cascade's box
   * takes in everything between the sun and its slice — so a car at the
   * driver's feet was drawn into all four maps, though only the nearest is
   * ever read where its shadow falls: 37 meshes × 4 cascades, two thirds of
   * the frame's draws. A merged city mesh spans every slice and gains nothing
   * from this; something small and self-contained does. Returns the undo.
   */
  limit(at: THREE.Object3D, reach: number, casters: THREE.Object3D[]): () => void {
    const entry = { at, reach, casters };
    this.limited.push(entry);
    return () => {
      const i = this.limited.indexOf(entry);
      if (i >= 0) this.limited.splice(i, 1);
      for (const c of casters) c.castShadow = true;
    };
  }

  private cascade(i: number) {
    const csm = this.csm;
    if (!csm || !this.limited.length) return;
    const cam = csm.camera as THREE.PerspectiveCamera;
    const far = Math.min(cam.far, csm.maxFar);
    const lo = (csm.breaks[i - 1] ?? 0) * far;
    const hi = (csm.breaks[i] ?? 1) * far;
    // the cascades fade into each other (`fade`) over part of their length: a caster near a seam draws into both
    const pad = (hi - lo) * 0.25;
    for (const x of this.limited) {
      const depth = -x.at.getWorldPosition(this.at).applyMatrix4(cam.matrixWorldInverse).z;
      const cast = depth + x.reach >= lo - pad && depth - x.reach <= hi + pad;
      for (const c of x.casters) c.castShadow = cast;
    }
  }

  /** Set a material up for the cascades, keeping whatever shader hook it already has. */
  prepare(material: THREE.Material) {
    if (!this.csm) return;
    const own = material.onBeforeCompile;
    const ownKey = material.customProgramCacheKey?.bind(material);
    this.csm.setupMaterial(material);
    const csmHook = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      csmHook.call(material, shader, renderer);
      own.call(material, shader, renderer);
    };
    if (ownKey) material.customProgramCacheKey = () => `${ownKey()}-csm`;
  }

  /** Point the cascades along the sun and give them its colour and strength. */
  follow(sunDir: THREE.Vector3, color: THREE.Color, intensity: number, visible: boolean) {
    if (!this.csm) return;
    this.csm.lightDirection.copy(sunDir).negate();
    for (const l of this.csm.lights) {
      l.color.copy(color);
      l.intensity = intensity;
      l.visible = visible;
    }
    this.csm.update();
  }

  resize() {
    this.csm?.updateFrustums();
  }

  dispose() {
    this.csm?.dispose();
    this.csm?.remove();
  }
}
