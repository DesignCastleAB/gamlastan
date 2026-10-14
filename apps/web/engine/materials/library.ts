import * as THREE from "three";
import { applySurface } from "./surfaces";

/**
 * The shared material library.
 *
 * Every surface on the island is one of these, and every system asks for it by
 * name rather than making its own. That is what makes the island read as one
 * place, and it is also what keeps draw calls down: two meshes on the same
 * material can be merged or instanced, two meshes on look-alike materials cannot.
 *
 * The names are the contract: generators, the audit and the engine all use them.
 */
export type MaterialName =
  | "plaster"
  | "brick"
  | "limestone"
  | "granite"
  | "clay_tile"
  | "sheet_metal"
  | "copper"
  | "falu_timber"
  | "oak"
  | "tarred_wood"
  | "iron"
  | "glass"
  | "brass"
  | "cloth"
  | "water"
  | "leaf";

interface Spec {
  color: string;
  roughness: number;
  metalness: number;
}

/** base colour, and the midpoint of each roughness range */
const SPECS: Record<MaterialName, Spec> = {
  plaster: { color: "#ffffff", roughness: 0.9, metalness: 0 }, // tinted per instance
  brick: { color: "#8f4f3a", roughness: 0.86, metalness: 0 },
  limestone: { color: "#b9b2a3", roughness: 0.78, metalness: 0 },
  granite: { color: "#7d7873", roughness: 0.75, metalness: 0 },
  clay_tile: { color: "#9c543c", roughness: 0.75, metalness: 0 },
  sheet_metal: { color: "#2e3033", roughness: 0.52, metalness: 0 },
  copper: { color: "#7fa392", roughness: 0.68, metalness: 0 },
  falu_timber: { color: "#8c3b2b", roughness: 0.9, metalness: 0 },
  oak: { color: "#5a4430", roughness: 0.7, metalness: 0 },
  tarred_wood: { color: "#2f2a25", roughness: 0.7, metalness: 0 },
  iron: { color: "#2a2a2b", roughness: 0.6, metalness: 0.9 },
  glass: { color: "#1e2528", roughness: 0.07, metalness: 0 },
  brass: { color: "#c9a86b", roughness: 0.4, metalness: 1 },
  cloth: { color: "#57534c", roughness: 0.95, metalness: 0 },
  water: { color: "#34566a", roughness: 0.06, metalness: 0 },
  // the linden's crown
  leaf: { color: "#4f6b35", roughness: 0.8, metalness: 0 },
};

/**
 * Terrain layers: splatted into the ground material, not materials
 * of their own.
 */
export const TERRAIN_LAYERS = {
  grass: { color: "#6f7f48", roughness: 0.9 },
  earth: { color: "#5c4a3a", roughness: 0.95 },
} as const;

/**
 * The plaster tints: ochre, saffron, rust red, pale sage, cream,
 * grey-white. A house carries one as a per-instance colour over the one plaster
 * material; the tint never means anything.
 */
export const PLASTER_TINTS = ["#c4a067", "#cdaf78", "#a65f45", "#a7b097", "#e4dac2", "#d6d4cd"] as const;

export const MATERIAL_NAMES = Object.keys(SPECS) as MaterialName[];

export class MaterialLibrary {
  private readonly made = new Map<MaterialName, THREE.MeshStandardMaterial>();

  /** `prepare` runs on every material the library makes: the cascaded shadows set themselves up there. */
  constructor(private readonly prepare: (m: THREE.Material) => void = () => {}) {}

  get(name: MaterialName): THREE.MeshStandardMaterial {
    let m = this.made.get(name);
    if (!m) {
      const s = SPECS[name];
      // every mesh is drawn from a Batch, which gives each vertex a colour: white,
      // or a house's tint on plaster (core/batch.ts)
      m = new THREE.MeshStandardMaterial({ color: s.color, roughness: s.roughness, metalness: s.metalness, vertexColors: true });
      m.name = name;
      applySurface(m, name);
      this.prepare(m);
      this.made.set(name, m);
    }
    return m;
  }

  dispose() {
    for (const m of this.made.values()) m.dispose();
    this.made.clear();
  }
}
