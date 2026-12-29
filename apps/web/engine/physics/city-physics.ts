import type RAPIER_NS from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { CityData } from "../city/osm-city";
import { railings, slab } from "../city/road-surfaces";
import { DECK_OVERHANG, setTerrain, type Terrain } from "../city/terrain";

type Rapier = typeof RAPIER_NS;
type XZ = [number, number];

/**
 * Gamla Stan as something to walk against (actors/walker.ts).
 *
 * The city the eye sees (city/osm-city.ts) is built again here as the few
 * shapes a body can touch, straight from the same `CityData`, so the two can
 * never disagree about where a wall is:
 *
 * - the islands' ground: one closed trimesh per island, its top the very
 *   triangles the city lays its ground with (city/terrain.ts `drape`), so the
 *   ground a foot or a wheel meets is the ground the eye sees, slope for slope.
 *   There is no ground over the water, so a walker who steps off a quay falls
 *   in — the walker fishes them out (`WATER_Y`), which reads better than an
 *   invisible railing along every quay;
 * - the bridges: a wedge per deck piece (city/terrain.ts `deckPieces`) whose
 *   top is the drawn deck, which starts and ends on the ground where the bridge
 *   lands — no step up onto a bridge anywhere, for feet or for wheels;
 * - the flights of steps: nothing of their own — the island's ground under
 *   them is the slope their treads straddle, a steady climb for a stride;
 * - every house standing on the street: one thin cuboid per wall edge, from
 *   below its ground to the roof's top. Cuboids rather than a trimesh because they have
 *   thickness — a capsule that is ever pushed a few centimetres into one is
 *   pushed back out, where a zero-thickness triangle would let it through.
 *   Raised parts (`minHeight > 0.5`: the arches and bridges between houses) do
 *   not reach the street and are left out, so the passages under them stay open.
 *
 * All of it is fixed: one static body, nothing ever moves but the walker.
 */
export const WALL_THICKNESS = 0.3;
/** the water's surface; a walker whose feet sink this far below it has fallen in */
export const WATER_Y = -1;

export interface CityPhysicsStats {
  colliders: number;
  walls: number;
  bridges: number;
  islands: number;
  ms: number;
}

export class CityPhysics {
  readonly world: RAPIER_NS.World;
  readonly stats: CityPhysicsStats;

  constructor(
    readonly R: Rapier,
    data: CityData,
  ) {
    const t0 = performance.now();
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    const body = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    let walls = 0;
    let bridges = 0;
    const ground = setTerrain(data);

    for (const isl of data.islands) this.island(body, ground, isl.outline);

    for (const st of data.streets) {
      // bridges: a wedge under each piece of every deck, its top the drawn deck; the pieces at a segment's
      // ends run on as the drawn deck does, so a bend has no slot in it
      if (st.bridge) {
        for (const seg of ground.deckPieces(st))
          seg.forEach(([a, b, ya, yb, land], k) => {
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            // over land the deck is the ground, and the island's own mesh carries it
            if (len < 0.01 || land) return;
            const ux = (b[0] - a[0]) / len;
            const uz = (b[1] - a[1]) / len;
            const e0 = k === 0 ? DECK_OVERHANG : 0;
            const e1 = k === seg.length - 1 ? DECK_OVERHANG : 0;
            this.wedge(body, [a[0] - ux * e0, a[1] - uz * e0], [b[0] + ux * e1, b[1] + uz * e1], ya, yb, st.width / 2);
            bridges++;
          });
        continue;
      }
      // steps are walked on the ground itself: the city lays each tread level across the slope, straddling
      // it by half a riser (city/terrain.ts `stairs`), so a foot on the slope is on a tread to a few
      // centimetres. A solid step or wedge would stand proud of the ground wherever the hillside falls away
      // across the flight, and catch the stride at its side.
    }

    if (data.roads) {
      // the pavements: raised slabs, their rims the kerbs a wheel bumps up
      for (const p of data.roads.walk) this.pavement(body, ground, p);
      // the bridges' railings
      for (const r of railings(ground)) {
        const len = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]);
        this.box(body, r.a[0], r.a[1], r.b[0], r.b[1], len + 0.1, 0.05, Math.min(r.ya, r.yb) - 0.3, Math.max(r.ya, r.yb) + 1.1);
      }
    }

    // houses: a wall per outline edge, courtyard rings too
    for (const b of data.buildings) {
      if (b.minHeight > 0.5) continue;
      const base = ground.base(b);
      const top = base + Math.max(3, b.height);
      const rings = [b.outline, ...(b.holes ?? [])];
      rings.forEach((ring, r) => {
        // the wall's thickness goes into the house, so its face is the drawn façade and the narrowest
        // gränd keeps its full width: into the outline, and out of a courtyard's ring
        const side = (signedArea(ring) > 0 ? 1 : -1) * (r === 0 ? 1 : -1);
        for (let i = 0; i < ring.length; i++) {
          const [x1, z1] = ring[i]!;
          const [x2, z2] = ring[(i + 1) % ring.length]!;
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.05) continue;
          const ix = (-(z2 - z1) / len) * side * (WALL_THICKNESS / 2);
          const iz = ((x2 - x1) / len) * side * (WALL_THICKNESS / 2);
          // a little longer than the edge, so the corners close with no slot between walls
          this.box(body, x1 + ix, z1 + iz, x2 + ix, z2 + iz, len + WALL_THICKNESS, WALL_THICKNESS / 2, base - 0.5, top);
          walls++;
        }
      });
    }

    // one step so the broad phase knows every collider before the first query
    this.world.step();
    this.stats = { colliders: this.world.colliders.len(), walls, bridges, islands: data.islands.length, ms: performance.now() - t0 };
  }

  /**
   * An island as a solid: its ground (the city's own triangles, at the ground's
   * height) for a top, its quay walls down to a flat bottom under the water, as
   * a closed trimesh with outward faces.
   *
   * A bare sheet of triangles is not enough: the capsule settles a few
   * millimetres into it, the controller's next cast starts in contact (a time
   * of impact of zero, the up normal) and he stops dead mid-stride, a few times
   * a second. A closed, oriented mesh (`FIX_INTERNAL_EDGES` implies
   * `ORIENTED`) knows its inside from its outside, so a shallow overlap is
   * pushed back up instead of blocking the move.
   */
  private island(body: RAPIER_NS.RigidBody, ground: Terrain, outline: XZ[]) {
    const { ring, verts: top, tris } = ground.drape(outline);
    const n = top.length;
    const m = ring.length;
    let lowest = Infinity;
    const verts = new Float32Array((n + m) * 3);
    top.forEach(([x, z], i) => {
      const y = ground.ground(x, z);
      lowest = Math.min(lowest, y);
      verts.set([x, y, z], i * 3);
    });
    const bottom = lowest - 3;
    ring.forEach(([x, z], i) => verts.set([x, bottom, z], (n + i) * 3));
    // the ring's points are among the top's (drape keeps them): find each one's index there
    const key = ([x, z]: XZ) => `${Math.round(x * 1000)},${Math.round(z * 1000)}`;
    const at = new Map<string, number>();
    top.forEach((p, i) => at.set(key(p), i));
    const ringTop = ring.map((p) => at.get(key(p)) ?? -1);
    const idx: number[] = [];
    const p = (i: number) => new THREE.Vector3(verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!);
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    /** push a triangle wound so its face normal points along `out` */
    const tri = (a: number, b: number, c: number, out: THREE.Vector3) => {
      if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) return;
      const pa = p(a);
      e1.subVectors(p(b), pa).cross(e2.subVectors(p(c), pa));
      if (e1.dot(out) >= 0) idx.push(a, b, c);
      else idx.push(a, c, b);
    };
    const up = new THREE.Vector3(0, 1, 0);
    const down = new THREE.Vector3(0, -1, 0);
    for (let k = 0; k < tris.length; k += 3) tri(tris[k]!, tris[k + 1]!, tris[k + 2]!, up);
    const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
    for (const t of THREE.ShapeUtils.triangulateShape(contour, [])) tri(n + t[0]!, n + t[1]!, n + t[2]!, down);
    // the quay faces, outward: the outline's winding says which side of each edge the land is on
    const area = signedArea(ring);
    const out = new THREE.Vector3();
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const [x1, z1] = ring[i]!;
      const [x2, z2] = ring[j]!;
      out.set(z2 - z1, 0, -(x2 - x1));
      if (area < 0) out.negate();
      tri(ringTop[i]!, ringTop[j]!, n + j, out);
      tri(ringTop[i]!, n + j, n + i, out);
    }
    const flags = this.R.TriMeshFlags.FIX_INTERNAL_EDGES | this.R.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES;
    this.world.createCollider(this.R.ColliderDesc.trimesh(verts, new Uint32Array(idx), flags), body);
  }

  /** A pavement: a closed slab, its top a kerb over the ground, its bottom well in it (closed for the same reason an island is). */
  private pavement(body: RAPIER_NS.RigidBody, ground: Terrain, poly: XZ[][]) {
    const s = slab(ground, poly);
    const n = s.verts.length;
    const verts = new Float32Array(n * 6);
    s.verts.forEach(([x, z], i) => {
      const g = ground.ground(x, z);
      verts.set([x, g + ground.surfaces.rise(x, z), z], i * 3);
      verts.set([x, g - 0.6, z], (n + i) * 3);
    });
    const idx: number[] = [];
    // each edge of the top that only one triangle has is the rim: walled down to the bottom
    const rim = new Map<string, [number, number]>();
    for (let k = 0; k < s.tris.length; k += 3) {
      // drape winds anticlockwise in (x, z), which faces down: turned over for the top
      const [a, b, c] = [s.tris[k]!, s.tris[k + 2]!, s.tris[k + 1]!];
      idx.push(a, b, c, n + a, n + c, n + b);
      for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
        const back = `${q},${p}`;
        if (rim.has(back)) rim.delete(back);
        else rim.set(`${p},${q}`, [p, q]);
      }
    }
    for (const [p, q] of rim.values()) idx.push(p, n + p, n + q, p, n + q, q);
    if (!idx.length) return;
    const flags = this.R.TriMeshFlags.FIX_INTERNAL_EDGES | this.R.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES;
    this.world.createCollider(this.R.ColliderDesc.trimesh(verts, new Uint32Array(idx), flags), body);
  }

  /** A deck piece as a solid: from (a, ya) to (b, yb) along its line, `half` either side, a metre and a half deep. */
  private wedge(body: RAPIER_NS.RigidBody, a: XZ, b: XZ, ya: number, yb: number, half: number) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const px = (-(b[1] - a[1]) / len) * half;
    const pz = ((b[0] - a[0]) / len) * half;
    const lo = Math.min(ya, yb) - 1.5;
    const pts = new Float32Array([
      a[0] + px, ya, a[1] + pz,
      a[0] - px, ya, a[1] - pz,
      b[0] + px, yb, b[1] + pz,
      b[0] - px, yb, b[1] - pz,
      a[0] + px, lo, a[1] + pz,
      a[0] - px, lo, a[1] - pz,
      b[0] + px, lo, b[1] + pz,
      b[0] - px, lo, b[1] - pz,
    ]);
    const desc = this.R.ColliderDesc.convexHull(pts);
    if (desc) this.world.createCollider(desc, body);
  }

  /** A box along the segment (x1,z1)–(x2,z2): `length` long, `halfWidth` either side, from `y0` to `y1`. */
  private box(body: RAPIER_NS.RigidBody, x1: number, z1: number, x2: number, z2: number, length: number, halfWidth: number, y0: number, y1: number) {
    const yaw = Math.atan2(-(z2 - z1), x2 - x1);
    const s = Math.sin(yaw / 2);
    const desc = this.R.ColliderDesc.cuboid(length / 2, (y1 - y0) / 2, halfWidth)
      .setTranslation((x1 + x2) / 2, (y0 + y1) / 2, (z1 + z2) / 2)
      .setRotation({ x: 0, y: s, z: 0, w: Math.cos(yaw / 2) });
    this.world.createCollider(desc, body);
  }

  dispose() {
    this.world.free();
  }
}

/** Twice the ring's area in the x–z plane: positive when it runs anticlockwise with x right and z up the page. */
function signedArea(ring: XZ[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, z1] = ring[i]!;
    const [x2, z2] = ring[(i + 1) % ring.length]!;
    a += x1 * z2 - x2 * z1;
  }
  return a;
}

/** Rapier, loaded once and only when someone first walks: its wasm is ~2 MB the default page never needs. */
let rapier: Promise<Rapier> | null = null;
export function loadRapier(): Promise<Rapier> {
  rapier ??= import("@dimforge/rapier3d-compat").then(async (m) => {
    const R = (m.default ?? m) as Rapier;
    await R.init();
    return R;
  });
  return rapier;
}
