import * as THREE from "three";
import type { Quality } from "../core/quality";
import type { OsmCity } from "../city/osm-city";
import { ROAD_LIFT } from "../city/roads";
import { WATER } from "../city/surface-map";
import { PlanarMirror, streetMirror, waterMirror } from "./mirror";
import { world } from "./uniforms";

/** how far off the water still counts, m: from deep in the town its strip on the horizon keeps the sky's map */
const WATER_NEAR = 320;

/**
 * When the planar reflections (render/mirror.ts) are worth drawing: the
 * water's when a ray of the view meets it near enough, the street's when it is
 * wet. Each is one more drawing of the town, so neither is drawn unseen.
 */
export class Mirrors {
  private readonly water: PlanarMirror | null;
  private readonly street: PlanarMirror | null;
  private readonly ray = new THREE.Vector3();
  private unseen = 99;
  private frames = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    q: Quality,
    private readonly city: OsmCity,
    private readonly hide: { water: THREE.Object3D[]; street: THREE.Object3D[] },
  ) {
    this.water = q.waterMirror > 0 ? new PlanarMirror(waterMirror, q.waterMirror) : null;
    this.street = q.streetMirror > 0 ? new PlanarMirror(streetMirror, q.streetMirror) : null;
  }

  /** does the view meet the water within reach? a net of rays over the screen, against the map of what is where */
  private seesWater(): boolean {
    const c = this.camera;
    const reach = WATER_NEAR + c.position.y * 4;
    for (let j = 0; j < 7; j++)
      for (let i = 0; i < 7; i++) {
        this.ray.set(i / 3 - 1, j / 3 - 1, 0.5).unproject(c).sub(c.position).normalize();
        if (this.ray.y > -1e-3) continue;
        const t = -c.position.y / this.ray.y;
        if (t < reach && this.city.terrain.surfaces.at(c.position.x + this.ray.x * t, c.position.z + this.ray.z * t) === WATER) return true;
      }
    return false;
  }

  /** `at`: the car being driven, whose ground the wet street's mirror lies on; else the ground ahead of the camera */
  render(at: THREE.Vector3 | null) {
    // the mirrors use the shadow maps as the last frame drew them: the first frames have none yet
    if (++this.frames < 4) return;
    const c = this.camera;
    c.updateMatrixWorld();
    if (this.water) {
      // kept a few frames past the last sight of it, so an edge of the screen does not flicker
      this.unseen = this.seesWater() ? 0 : this.unseen + 1;
      if (this.unseen < 12) this.water.render(this.renderer, this.scene, c, 0, this.hide.water);
      else this.water.off();
    }
    if (this.street) {
      let level: number | null = null;
      if (world.uWet.value > 0.05) {
        c.getWorldDirection(this.ray);
        const flat = Math.hypot(this.ray.x, this.ray.z) || 1;
        const x = at?.x ?? c.position.x + (this.ray.x / flat) * 7;
        const z = at?.z ?? c.position.z + (this.ray.z / flat) * 7;
        // from high over the roofs a puddle is too small to hold anything
        const y = this.city.terrain.road(x, z) + ROAD_LIFT;
        if (this.city.terrain.surfaces.at(x, z) !== WATER && c.position.y - y < 40) level = y;
      }
      if (level !== null) this.street.render(this.renderer, this.scene, c, level, this.hide.street);
      else this.street.off();
    }
  }

  dispose() {
    this.water?.dispose();
    this.street?.dispose();
  }
}
