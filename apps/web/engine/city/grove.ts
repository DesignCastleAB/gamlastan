import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { CityMaterials } from "./materials";

type XZ = [number, number];

/**
 * The old town's trees — standing where OpenStreetMap maps them: the lindens
 * of Slottsbacken, Mynttorget, the Riddarhuset garden.
 *
 * A linden the way games draw one: a bark-textured trunk that forks into
 * limbs, and a crown of leaf cards — photographed leaf clusters
 * (scripts/city/trees.mjs), cut out by their alpha, dozens of them in an
 * ellipsoid. Their normals point out from the crown's heart, so the crown
 * lights as one soft mass; each card is darker the deeper and lower it sits.
 * Three trees are grown and instanced over every spot, turned and scaled;
 * the crowns sway in the wind.
 */
const VARIANTS = 3;

/** a small seeded random, so the same trees grow every time */
function rng(seed: number) {
  let s = seed * 9301 + 49297;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

const UP = new THREE.Vector3(0, 1, 0);
/** the trunk's radius at its foot, metres, before the tree's own scale */
const TRUNK_RADIUS = 0.3;
const FACE = new THREE.Vector3(0, 0, 1);

/** A tapered limb from `from` along `dir`, its bark uv in metres (0.6 m a repeat). */
function limb(from: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number, r1: number, segs = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, len, segs, 1, true);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const around = (2 * Math.PI * r0) / 0.6;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * around, (uv.getY(i) * len) / 0.6);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize()));
  g.translate(from.x, from.y, from.z);
  return g;
}

/** One tree. `far`: the same tree for a distance — fewer, larger leaf cards and no twigs. */
function grow(seed: number, far = false): { wood: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const r = rng(seed);
  const trunkH = 3.2 + r() * 1.0;
  const lean = new THREE.Vector3((r() - 0.5) * 0.12, 1, (r() - 0.5) * 0.12).normalize();
  const parts = [limb(new THREE.Vector3(0, -0.3, 0), lean, trunkH + 0.3, TRUNK_RADIUS, 0.2, far ? 6 : 10)];
  const fork = lean.clone().multiplyScalar(trunkH);
  // limbs: up and out from the fork, and a few twigs off each
  const limbs = 5 + Math.floor(r() * 2);
  for (let i = 0; i < limbs; i++) {
    const a = (i / limbs) * Math.PI * 2 + r() * 0.6;
    const up = 0.9 + r() * 0.6;
    const d = new THREE.Vector3(Math.cos(a), up, Math.sin(a)).normalize();
    const len = 3.8 + r() * 1.6;
    const start = fork.clone().addScaledVector(lean, -r() * 0.6);
    parts.push(limb(start, d, len, 0.15, 0.05, far ? 4 : 6));
    const end = start.clone().addScaledVector(d, len * 0.6);
    for (let k = 0; k < (far ? 0 : 2); k++) {
      const b = a + (r() - 0.5) * 1.6;
      parts.push(limb(end, new THREE.Vector3(Math.cos(b), 0.6 + r() * 0.8, Math.sin(b)), 1.6 + r(), 0.06, 0.02, 4));
    }
  }
  const wood = mergeGeometries(parts.map((p) => p.toNonIndexed()), false)!;

  // the crown: leaf cards in an ellipsoid over the fork
  const centre = new THREE.Vector3(fork.x, trunkH + 4.2, fork.z);
  const radii = new THREE.Vector3(4.2 + r() * 0.8, 3.6 + r() * 0.6, 4.2 + r() * 0.8);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const cards = far ? 60 : 220;
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0; i < cards; i++) {
    // a point in the ellipsoid, most of them near its skin
    const dir = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    if (dir.lengthSq() > 1 || dir.lengthSq() < 0.01) {
      i--;
      continue;
    }
    dir.normalize();
    const depth = 0.5 + 0.5 * Math.sqrt(r());
    const at = new THREE.Vector3(dir.x * radii.x, dir.y * radii.y, dir.z * radii.z).multiplyScalar(depth).add(centre);
    const size = (1.1 + r() * 0.7) * (far ? 1.9 : 1);
    // facing out of the crown, give or take 40°, turned about itself: few cards are ever seen edge-on
    q.setFromUnitVectors(FACE, dir).multiply(new THREE.Quaternion().setFromEuler(e.set((r() - 0.5) * 1.4, (r() - 0.5) * 1.4, r() * Math.PI * 2)));
    const half = size / 2;
    const corners = [
      new THREE.Vector3(-half, -half, 0),
      new THREE.Vector3(half, -half, 0),
      new THREE.Vector3(half, half, 0),
      new THREE.Vector3(-half, half, 0),
    ].map((c) => c.applyQuaternion(q).add(at));
    // one of the two clusters in the atlas, either way round
    const u0 = r() < 0.5 ? 0 : 0.5;
    const flip = r() < 0.5;
    const us = flip ? [u0 + 0.5, u0, u0, u0 + 0.5] : [u0, u0 + 0.5, u0 + 0.5, u0];
    const vs = [1, 1, 0, 0];
    // light: the crown as one mass, darker inside and underneath
    const shade = (0.5 + 0.5 * depth) * (0.72 + 0.28 * (dir.y * 0.5 + 0.5));
    const tint = 0.9 + r() * 0.2;
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const c = corners[k]!;
      pos.push(c.x, c.y, c.z);
      const n = c.clone().sub(centre).normalize();
      nor.push(n.x, n.y, n.z);
      uv.push(us[k]!, vs[k]!);
      col.push(shade * tint, shade * (0.95 + r() * 0.1), shade * tint * 0.9);
    }
  }
  const crown = new THREE.BufferGeometry();
  crown.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  crown.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  crown.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  crown.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  crown.computeBoundingSphere();
  return { wood, crown };
}

/** Nearer than this a tree is drawn in full; past it, its light twin. */
const NEAR = 70;

/**
 * The grove is two batched meshes, the wood and the crowns: every variant's
 * near and far tree is a geometry in each, and every spot an instance that
 * shows its variant's near or far twin. A batch is one multi-draw however many
 * geometries it holds, and it culls its instances one by one against whatever
 * camera draws it — the view's, and each shadow cascade's — so a street view
 * draws only the lindens in sight, and a far cascade only those in its slice.
 * Twelve instanced meshes (three variants × near and far × wood and crown),
 * each drawn whole with culling off because their instances moved between
 * sets, came to 21 draws a frame and every tree in every pass.
 */
export class Grove {
  readonly root = new THREE.Group();
  private readonly spots: { x: number; z: number; v: number; id: number; s: number }[] = [];
  /** per variant: the [near, far] geometry ids in each batch */
  private readonly geos: { wood: [number, number]; crown: [number, number] }[] = [];
  private wood: THREE.BatchedMesh | null = null;
  private crown: THREE.BatchedMesh | null = null;
  private readonly last = new THREE.Vector3(Infinity, 0, 0);

  constructor(materials: CityMaterials, spots: readonly XZ[], ground: (x: number, z: number) => number) {
    this.root.name = "gamla-stan:grove";
    if (!spots.length) return;
    const trees = Array.from({ length: VARIANTS }, (_, v) => ({ near: grow(v + 1), far: grow(v + 1, true) }));
    const count = (g: THREE.BufferGeometry) => g.getAttribute("position").count;
    const woodVerts = trees.reduce((n, t) => n + count(t.near.wood) + count(t.far.wood), 0);
    const crownVerts = trees.reduce((n, t) => n + count(t.near.crown) + count(t.far.crown), 0);
    const wood = new THREE.BatchedMesh(spots.length, woodVerts, 0, materials.bark());
    const crown = new THREE.BatchedMesh(spots.length, crownVerts, 0, materials.leaves());
    crown.customDepthMaterial = materials.leafDepth();
    for (const t of trees)
      this.geos.push({
        wood: [wood.addGeometry(t.near.wood), wood.addGeometry(t.far.wood)],
        crown: [crown.addGeometry(t.near.crown), crown.addGeometry(t.far.crown)],
      });
    spots.forEach(([x, z], i) => {
      const h = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
      const s = 1.0 + h * 0.3;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, ground(x, z), z), new THREE.Quaternion().setFromAxisAngle(UP, h * Math.PI * 2), new THREE.Vector3(s, s, s));
      const v = i % VARIANTS;
      const id = wood.addInstance(this.geos[v]!.wood[1]);
      crown.addInstance(this.geos[v]!.crown[1]);
      wood.setMatrixAt(id, m);
      crown.setMatrixAt(id, m);
      this.spots.push({ x, z, v, id, s });
    });
    for (const [mesh, name] of [
      [wood, "wood"],
      [crown, "crown"],
    ] as const) {
      mesh.name = `grove:${name}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // culled per tree, not sorted: the crowns are cut out, not blended, and a sort in every pass costs more than it saves
      mesh.sortObjects = false;
      this.root.add(mesh);
    }
    this.wood = wood;
    this.crown = crown;
  }

  /**
   * Each tree's trunk where it meets the ground, for the physics (physics/furniture.ts): the drawn
   * trunk's foot has a radius of `TRUNK_RADIUS` at scale 1, and every tree is scaled as it is drawn.
   */
  get trunks(): { x: number; z: number; r: number }[] {
    return this.spots.map(({ x, z, s }) => ({ x, z, r: TRUNK_RADIUS * s }));
  }

  /** Swap trees between their near and far twins when the camera has moved a few metres. */
  update(camera: THREE.Camera) {
    const p = camera.position;
    if (!this.wood || !this.crown || p.distanceToSquared(this.last) < 9) return;
    this.last.copy(p);
    for (const s of this.spots) {
      const far = Math.hypot(s.x - p.x, s.z - p.z, p.y) > NEAR ? 1 : 0;
      const g = this.geos[s.v]!;
      this.wood.setGeometryIdAt(s.id, g.wood[far]);
      this.crown.setGeometryIdAt(s.id, g.crown[far]);
    }
  }
}
