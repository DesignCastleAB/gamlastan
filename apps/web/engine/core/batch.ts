import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { MaterialLibrary, MaterialName } from "../materials/library";
import type { Part } from "./assets";

/**
 * Static geometry, merged per material.
 *
 * A batch collects everything placed in one area — a block's houses and every
 * window, portal and anchor on them — and builds one mesh per library
 * material. A whole block is then about six draw calls however many pieces it
 * has. Changing anything rebuilds the batch, which is rare, and a rebuild is a
 * few milliseconds.
 *
 * Every vertex carries a colour: white for most materials, the house's tint
 * for plaster. So a street of six tints is still one plaster mesh.
 */
const WHITE = new THREE.Color(1, 1, 1);

interface Pending {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

export class Batch {
  private readonly pending = new Map<MaterialName, Pending[]>();
  readonly group = new THREE.Group();
  private built: THREE.Mesh[] = [];

  constructor(
    private readonly lib: MaterialLibrary,
    readonly name: string,
    private readonly shadows = { cast: true, receive: true },
  ) {
    this.group.name = name;
  }

  /**
   * Place `parts` (from an asset, or built in code) with `matrix`. `tint`
   * colours the plaster; `light` colours the glass, which is how a window
   * says it is lit (materials/surfaces.ts): white glass is dark.
   */
  add(parts: readonly Part[], matrix: THREE.Matrix4, tint?: THREE.Color, light?: THREE.Color) {
    for (const p of parts)
      this.addGeometry(p.material, p.geometry, matrix, p.material === "plaster" && tint ? tint : p.material === "glass" && light ? light : WHITE);
  }

  addGeometry(material: MaterialName, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, color: THREE.Color = WHITE) {
    let list = this.pending.get(material);
    if (!list) this.pending.set(material, (list = []));
    list.push({ geometry, matrix: matrix.clone(), color: color.clone() });
  }

  get empty() {
    return this.pending.size === 0;
  }

  /** Merge everything added since the last build into one mesh per material, replacing what was there. */
  build(): THREE.Group {
    this.clear();
    for (const [material, items] of this.pending) {
      const pieces: THREE.BufferGeometry[] = [];
      for (const it of items) {
        const g = (it.geometry.index ? it.geometry.toNonIndexed() : it.geometry.clone()).applyMatrix4(it.matrix);
        for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
        const n = g.getAttribute("position").count;
        const c = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          c[i * 3] = it.color.r;
          c[i * 3 + 1] = it.color.g;
          c[i * 3 + 2] = it.color.b;
        }
        g.setAttribute("color", new THREE.BufferAttribute(c, 3));
        pieces.push(g);
      }
      const merged = mergeGeometries(pieces, false);
      for (const g of pieces) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const mesh = new THREE.Mesh(merged, this.lib.get(material));
      mesh.name = `${this.name}:${material}`;
      mesh.castShadow = this.shadows.cast && material !== "glass" && material !== "water";
      mesh.receiveShadow = this.shadows.receive;
      this.built.push(mesh);
      this.group.add(mesh);
    }
    this.pending.clear();
    return this.group;
  }

  clear() {
    for (const m of this.built) {
      m.geometry.dispose();
      m.removeFromParent();
    }
    this.built = [];
  }

  dispose() {
    this.clear();
    this.pending.clear();
  }
}
