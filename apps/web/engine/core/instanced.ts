import * as THREE from "three";
import type { MaterialLibrary } from "../materials/library";
import type { Part } from "./assets";

/**
 * Many copies of one asset that move: ships, windmill sails, figures' markers.
 *
 * One InstancedMesh per material of the asset, so a whole fleet is three or
 * four draw calls however many ships it has. Anything that stands still goes
 * in a Batch instead (core/batch.ts); this is for what is repositioned every
 * frame, where re-merging would cost more than it saves.
 */
export class Instanced {
  readonly group = new THREE.Group();
  private readonly meshes: THREE.InstancedMesh[] = [];
  count = 0;

  constructor(lib: MaterialLibrary, parts: readonly Part[], readonly capacity: number, name: string, shadows = true) {
    this.group.name = name;
    for (const p of parts) {
      const g = p.geometry.clone();
      const n = g.getAttribute("position").count;
      // the library's materials read vertex colour (core/batch.ts); here it is white
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      const mesh = new THREE.InstancedMesh(g, lib.get(p.material), capacity);
      mesh.name = `${name}:${p.material}`;
      mesh.count = 0;
      mesh.castShadow = shadows && p.material !== "glass";
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
  }

  set(i: number, m: THREE.Matrix4) {
    for (const mesh of this.meshes) mesh.setMatrixAt(i, m);
  }

  /** Call after the matrices for this frame are set. */
  commit(count: number) {
    this.count = Math.min(count, this.capacity);
    for (const mesh of this.meshes) {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
  }
}
