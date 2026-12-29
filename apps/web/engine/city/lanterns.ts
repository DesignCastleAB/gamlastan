import * as THREE from "three";
import { LAMP_LIGHT, world } from "../render/uniforms";
import { bakeLampMap, type LightSpec } from "./lamp-light";
import { isRoad, type CityData } from "./osm-city";
import { ASPHALT } from "./surface-map";
import { setTerrain } from "./terrain";

/**
 * Gamla Stan's street lighting, each kind of place lit as Stockholm lights it.
 *
 *   - The lanes and gränder: black iron lanterns on wrought brackets, hung
 *     from the house walls about four and a half metres up, one every
 *     thirteen to sixteen metres, sides alternating on the wider lanes. Soft.
 *   - The squares' edges, the parks and the lanes with no house to hang from:
 *     the same lantern, lower, on a 3.3 m cast-iron post.
 *   - The old town's roads — Skeppsbron, Slottskajen, Norrbro, Strömbron,
 *     Riddarhustorget: Stockholm's catenary lamps, a round lamp hung on a
 *     wire over the middle of the road between the house walls either side
 *     (or a wall and a slim pole); where there is nothing to string a wire
 *     from, a 6 m period pole with a bigger lantern at the kerb.
 *   - Centralbron, the trunk road: tall slim modern poles with a flat LED
 *     head over the carriageway, on its outer edges, thirty metres apart, a
 *     cooler white.
 *
 * Nothing stands in a carriageway, in a house, or in the water (a bridge's
 * deck excepted). Every lamp, pole and wire in the town is one merged mesh
 * with one material: the iron dark, the glass (`aGlow`) pale by day and
 * burning at night, bright enough to bloom (render/pipeline.ts). The light
 * they throw is not here at all — it is a map every city surface reads
 * (city/lamp-light.ts), each light with its own height, reach, strength and
 * colour — so the whole of it is one draw call and no lights.
 */
type XZ = [number, number];

/** fract(sin(n) * 43758.5453), as elsewhere in the city */
const hash = (n: number) => {
  const s = Math.sin(n) * 43758.5453;
  return s - Math.floor(s);
};

/** How far a wall bracket holds its lantern off the wall, metres, to its centre. */
const ARM = 0.78;
/** The kinds of way that are walked through the open — parks, cycle tracks — and get no post if no house is near. */
const OPEN = new Set(["footway", "cycleway", "path", "steps"]);

/** The kinds of light: what hangs where, and what it throws. */
type Kind = "wall" | "low" | "period" | "catenary" | "led";
const WARM = LAMP_LIGHT.clone();
/** the modern road lamps' LED: still warm-white, but whiter than the lanterns */
const COOL = new THREE.Color("#fff1dd");
const SPEC: Record<Kind, { h: number; reach: number; power: number; color: THREE.Color; apart: number }> = {
  // h: the glass's centre above the street; apart: no two lights of any kind closer than this to one of these
  // reach: far enough that one lamp's pool meets the next one's along the street
  wall: { h: 4.6, reach: 11, power: 0.85, color: WARM, apart: 9 },
  low: { h: 3.3, reach: 10, power: 0.8, color: WARM, apart: 13 },
  period: { h: 5.9, reach: 16, power: 1.5, color: WARM, apart: 16 },
  catenary: { h: 7.4, reach: 18, power: 1.9, color: new THREE.Color("#ffe8cc"), apart: 16 },
  led: { h: 9.4, reach: 22, power: 2.2, color: COOL, apart: 14 },
};

/** A building wall, its outward normal, and how high it stands, for the brackets and wires to find. */
interface Wall {
  a: XZ;
  b: XZ;
  n: XZ;
  len: number;
  /** the wall's top, metres above the ground */
  top: number;
}

/** Walls that can carry a bracket or a wire, in 16 m cells. */
class WallGrid {
  private readonly cells = new Map<string, Wall[]>();
  add(w: Wall) {
    for (let i = Math.floor(Math.min(w.a[0], w.b[0]) / 16); i <= Math.floor(Math.max(w.a[0], w.b[0]) / 16); i++)
      for (let j = Math.floor(Math.min(w.a[1], w.b[1]) / 16); j <= Math.floor(Math.max(w.a[1], w.b[1]) / 16); j++) {
        const k = `${i},${j}`;
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push(w);
      }
  }
  /**
   * The nearest wall a ray from `p` along `dir` meets within `reach`, facing
   * back at `p`, at least `top` metres high, and far enough from the wall's
   * ends for a fixing — or null.
   */
  cast(p: XZ, dir: XZ, reach: number, top: number): { at: XZ; n: XZ; t: number; top: number } | null {
    let best: { at: XZ; n: XZ; t: number; top: number } | null = null;
    const seen = new Set<Wall>();
    const steps = Math.ceil(reach / 8);
    for (let s = 0; s <= steps; s++) {
      const x = p[0] + (dir[0] * reach * s) / steps;
      const z = p[1] + (dir[1] * reach * s) / steps;
      for (const w of this.cells.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`) ?? []) {
        if (seen.has(w)) continue;
        seen.add(w);
        // facing the street: its outward normal points back along the ray
        if (w.top < top || w.n[0] * dir[0] + w.n[1] * dir[1] > -0.5) continue;
        const ex = w.b[0] - w.a[0];
        const ez = w.b[1] - w.a[1];
        const den = dir[0] * ez - dir[1] * ex;
        if (Math.abs(den) < 1e-6) continue;
        const qx = w.a[0] - p[0];
        const qz = w.a[1] - p[1];
        const t = (qx * ez - qz * ex) / den;
        const u = (qx * dir[1] - qz * dir[0]) / den;
        if (t < 0.3 || t > reach || u * w.len < 0.5 || u * w.len > w.len - 0.5) continue;
        if (!best || t < best.t) best = { at: [p[0] + dir[0] * t, p[1] + dir[1] * t], n: w.n, t, top: w.top };
      }
    }
    return best;
  }
}

/** Street ribbons in 16 m cells, to ask whether a point is on a carriageway or a bridge's deck. */
class RibbonGrid {
  private readonly cells = new Map<string, { a: XZ; b: XZ; half: number }[]>();
  add(a: XZ, b: XZ, half: number) {
    const seen = new Set<string>();
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 8) + 1;
    for (let i = 0; i <= steps; i++) {
      const x = a[0] + ((b[0] - a[0]) * i) / steps;
      const z = a[1] + ((b[1] - a[1]) * i) / steps;
      for (const dx of [-1, 0, 1])
        for (const dz of [-1, 0, 1]) {
          const k = `${Math.floor(x / 16) + dx},${Math.floor(z / 16) + dz}`;
          if (seen.has(k)) continue;
          seen.add(k);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push({ a, b, half });
        }
    }
  }
  /** Whether (x, z) is within `slack` metres inside any ribbon's edge (negative slack: that far outside it). */
  on(x: number, z: number, slack = 0): boolean {
    for (const s of this.cells.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`) ?? []) {
      const dx = s.b[0] - s.a[0];
      const dz = s.b[1] - s.a[1];
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / l2));
      if (Math.hypot(s.a[0] + dx * t - x, s.a[1] + dz * t - z) < s.half - slack) return true;
    }
    return false;
  }
}

function inside(poly: XZ[], x: number, z: number) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function signedArea(poly: XZ[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
}

/** Outlines in 32 m cells by their bounding boxes, to ask whether a point is inside one. */
class PolyGrid {
  private readonly cells = new Map<string, XZ[][]>();
  add(poly: XZ[]) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const [x, z] of poly) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
    for (let i = Math.floor(x0 / 32); i <= Math.floor(x1 / 32); i++)
      for (let j = Math.floor(z0 / 32); j <= Math.floor(z1 / 32); j++) {
        const k = `${i},${j}`;
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push(poly);
      }
  }
  has(x: number, z: number) {
    return (this.cells.get(`${Math.floor(x / 32)},${Math.floor(z / 32)}`) ?? []).some((p) => inside(p, x, z));
  }
}

/** A placed light: where its glass hangs, which way it looks out (from its wall or kerb), and for a catenary its wire's two ends. */
export interface Lamp {
  kind: Kind;
  x: number;
  z: number;
  /** the street's height under it */
  y: number;
  n: XZ;
  /** a catenary's wire: its two fixings, on a wall or on a pole, and their height above the street */
  wire?: { ends: [XZ, XZ]; h: number; poles: boolean[] };
}

/** Where the town's lights go, kind by kind: the roads first, then the lanes, then the squares and the parks. */
export function placeLanterns(data: CityData): Lamp[] {
  const walls = new WallGrid();
  const houses = new PolyGrid();
  for (const bld of data.buildings) {
    if (bld.outline.length < 3) continue;
    if (bld.minHeight < 0.5) houses.add(bld.outline);
    // a wall must stand from the street to above a bracket, and be a house's, not a bridge's or a roof's
    const top = bld.height - bld.roofHeight;
    if (bld.minHeight > 0.5 || top < SPEC.wall.h + 1.2) continue;
    const poly = bld.outline;
    const s = signedArea(poly) > 0 ? 1 : -1;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1.4) continue;
      // outward: (dz, -dx) for a polygon whose (x, z) area is positive (city/osm-city.ts)
      walls.add({ a, b, len, top, n: [((b[1] - a[1]) / len) * s, (-(b[0] - a[0]) / len) * s] });
    }
  }
  const lie = setTerrain(data);
  const land = new PolyGrid();
  for (const isl of data.islands) land.add(isl.outline);
  const roads = new RibbonGrid();
  const decks = new RibbonGrid();
  const trunks = new RibbonGrid();
  for (const st of data.streets)
    for (let i = 1; i < st.points.length; i++) {
      const a = st.points[i - 1]!;
      const b = st.points[i]!;
      if (isRoad(st)) roads.add(a, b, st.width / 2);
      if (st.bridge) decks.add(a, b, st.width / 2);
      if (st.kind.startsWith("trunk")) trunks.add(a, b, st.width / 2);
    }
  /** Whether a post may stand here: on land or a bridge's deck, not in a house, not on a carriageway (its kerb strip allowed). */
  const standable = (x: number, z: number) => (land.has(x, z) || decks.on(x, z, 0.1)) && !houses.has(x, z) && !roads.on(x, z, 0.45) && (!data.roads || lie.surfaces.at(x, z) !== ASPHALT);

  const lamps: Lamp[] = [];
  const taken = new Map<string, Lamp[]>();
  const CELL = 16;
  const near = (x: number, z: number, kind: Kind, r = SPEC[kind].apart) => {
    const i = Math.floor(x / CELL);
    const j = Math.floor(z / CELL);
    for (let di = -2; di <= 2; di++)
      for (let dj = -2; dj <= 2; dj++)
        for (const l of taken.get(`${i + di},${j + dj}`) ?? []) if (Math.hypot(l.x - x, l.z - z) < Math.max(r, SPEC[l.kind].apart * 0.75)) return true;
    return false;
  };
  const put = (l: Lamp) => {
    lamps.push(l);
    const k = `${Math.floor(l.x / CELL)},${Math.floor(l.z / CELL)}`;
    let list = taken.get(k);
    if (!list) taken.set(k, (list = []));
    list.push(l);
  };
  /** Walk a polyline, calling `at` every `spacing` metres (jittered) with the point and the unit tangent. */
  const walk = (pts: XZ[], spacing: number, seed: number, at: (p: XZ, t: XZ, n: number) => void, closed = false) => {
    let carry = spacing * (0.3 + hash(seed * 1.7) * 0.4);
    let count = 0;
    const ring = closed ? [...pts, pts[0]!] : pts;
    for (let i = 1; i < ring.length; i++) {
      const [ax, az] = ring[i - 1]!;
      const [bx, bz] = ring[i]!;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      const tx = (bx - ax) / len;
      const tz = (bz - az) / len;
      let d = carry;
      for (; d < len; d += spacing * (0.9 + hash(seed + d) * 0.2)) at([ax + tx * d, az + tz * d], [tx, tz], count++);
      carry = d - len;
    }
  };
  // named first, the widest first, so a street's lights set the rhythm and the ways beside it fall in with it
  const streets = [...data.streets].sort((p, q) => Number(!!q.name) - Number(!!p.name) || q.width - p.width);

  // 1. Centralbron: modern poles on the carriageways' outer edges, their LED heads out over the road
  for (const st of streets.filter((s) => s.kind.startsWith("trunk"))) {
    const y = 0; // each lamp stands on its own ground: set at the end
    const w = st.width / 2;
    walk(st.points, 30, st.id, (p, [tx, tz], count) => {
      // an outer edge has no other carriageway just beyond it
      const sides = [1, -1].filter((s) => !trunks.on(p[0] - tz * s * (w + 4), p[1] + tx * s * (w + 4)));
      if (!sides.length) return;
      const s = sides[count % sides.length]!;
      const n: XZ = [-tz * s, tx * s];
      for (const off of [w + 0.7, w - 0.3]) {
        const x = p[0] + n[0] * off;
        const z = p[1] + n[1] * off;
        if (!standable(x, z) || near(x, z, "led")) continue;
        put({ kind: "led", x, z, y, n: [-n[0], -n[1]] });
        return;
      }
    });
  }

  // 2. the old town's roads: a catenary lamp over the middle where a wire can be strung, else a period pole at the kerb
  const WIRE_H = SPEC.catenary.h + 1.2;
  for (const st of streets.filter((s) => isRoad(s) && !s.kind.startsWith("trunk"))) {
    const y = 0; // each lamp stands on its own ground: set at the end
    const w = st.width / 2;
    let side = hash(st.id) < 0.5 ? 1 : -1;
    walk(st.points, 22, st.id, (p, [tx, tz]) => {
      side = -side;
      const nOf = (s: number): XZ => [-tz * s, tx * s];
      if (!st.bridge) {
        const hits = [1, -1].map((s) => walls.cast(p, nOf(s), w + 12, WIRE_H + 0.4));
        const ends: XZ[] = [];
        const poles: boolean[] = [];
        for (const [i, s] of [1, -1].entries()) {
          const hit = hits[i];
          if (hit) {
            ends.push(hit.at);
            poles.push(false);
            continue;
          }
          // no house on this side: a slim pole at the kerb to carry the wire, if one can stand there
          const n = nOf(s);
          const x = p[0] + n[0] * (w + 0.7);
          const z = p[1] + n[1] * (w + 0.7);
          if (standable(x, z)) {
            ends.push([x, z]);
            poles.push(true);
          }
        }
        const span = ends.length === 2 ? Math.hypot(ends[1]![0] - ends[0]![0], ends[1]![1] - ends[0]![1]) : 0;
        // strung between houses or poles either side, over 8 to 24 m
        if (span >= 8 && span <= 24) {
          // the lamp hangs over the road's middle, on the wire
          const u = ((p[0] - ends[0]![0]) * (ends[1]![0] - ends[0]![0]) + (p[1] - ends[0]![1]) * (ends[1]![1] - ends[0]![1])) / (span * span);
          const f = THREE.MathUtils.clamp(u, 0.25, 0.75);
          const x = ends[0]![0] + (ends[1]![0] - ends[0]![0]) * f;
          const z = ends[0]![1] + (ends[1]![1] - ends[0]![1]) * f;
          if (!near(x, z, "catenary")) put({ kind: "catenary", x, z, y, n: nOf(1), wire: { ends: [ends[0]!, ends[1]!], h: WIRE_H, poles } });
          return;
        }
      }
      // nothing to string a wire from: a period pole at the kerb, off the carriageway (on a bridge, at the parapet)
      for (const s of [side, -side]) {
        const n = nOf(s);
        for (const off of st.bridge ? [w - 0.3] : [w + 0.7, w - 0.3]) {
          const x = p[0] + n[0] * off;
          const z = p[1] + n[1] * off;
          if (!standable(x, z) || near(x, z, "period")) continue;
          put({ kind: "period", x, z, y, n: [-n[0], -n[1]] });
          return;
        }
      }
    });
  }

  // 3. the lanes, gränder and footways: wall lanterns, softer and closer; a low post where there is no house
  for (const st of streets.filter((s) => !isRoad(s))) {
    if (st.width < 1.5) continue;
    const y = 0; // each lamp stands on its own ground: set at the end
    const w = st.width / 2;
    let side = hash(st.id) < 0.5 ? 1 : -1;
    walk(st.points, st.width <= 3.7 ? 13 : 16, st.id, (p, [tx, tz]) => {
      if (near(p[0], p[1], "wall")) return;
      // on the wider lanes the sides take turns; an alley's lantern hangs on whichever wall is there
      side = st.width >= 5 ? -side : side;
      if (!st.bridge)
        for (const s of [side, -side]) {
          const hit = walls.cast(p, [-tz * s, tx * s], w + 3.5, SPEC.wall.h + 1.2);
          if (!hit) continue;
          const x = hit.at[0] + hit.n[0] * ARM;
          const z = hit.at[1] + hit.n[1] * ARM;
          if (!near(x, z, "wall")) put({ kind: "wall", x, z, y, n: hit.n });
          return;
        }
      if (!(st.name && !OPEN.has(st.kind)) && !st.bridge) return;
      for (const s of [side, -side]) {
        const n: XZ = [-tz * s, tx * s];
        for (const off of [w + 0.5, w - 0.3]) {
          const x = p[0] + n[0] * off;
          const z = p[1] + n[1] * off;
          if (!standable(x, z) || near(x, z, "low")) continue;
          put({ kind: "low", x, z, y, n: [-n[0], -n[1]] });
          return;
        }
      }
    });
  }

  // 4. round the squares: a wall lantern where a house fronts the square, else a low lantern post a
  //    little in from the edge; round the parks, low posts along their paths
  const rings: { outline: XZ[]; id: number; spacing: number; inset: number; square: boolean }[] = [
    ...data.squares.map((s) => ({ outline: s.outline, id: s.id, spacing: 18, inset: 1.6, square: true })),
    ...(data.greens ?? []).map((g) => ({ outline: g.outline, id: g.id, spacing: 34, inset: 1.0, square: false })),
  ].filter((r) => r.outline.length >= 3 && Math.abs(signedArea(r.outline)) > 250); // a court or a verge is lit from its street
  for (const r of rings) {
    const s = signedArea(r.outline) > 0 ? -1 : 1; // inward: the opposite of the walls' outward (dz, -dx)
    walk(
      r.outline,
      r.spacing,
      r.id,
      (p, [tx, tz]) => {
        const inward: XZ = [tz * s, -tx * s];
        const x = p[0] + inward[0] * r.inset;
        const z = p[1] + inward[1] * r.inset;
        if (!inside(r.outline, x, z)) return;
        const hit = r.square ? walls.cast([x, z], [-inward[0], -inward[1]], r.inset + 4, SPEC.wall.h + 1.2) : null;
        if (hit) {
          const wx = hit.at[0] + hit.n[0] * ARM;
          const wz = hit.at[1] + hit.n[1] * ARM;
          if (!near(wx, wz, "wall")) put({ kind: "wall", x: wx, z: wz, y: 0, n: hit.n });
          return;
        }
        if (!standable(x, z) || near(x, z, "low")) return;
        put({ kind: "low", x, z, y: 0, n: inward });
      },
      true,
    );
  }
  // 5. across the middle of a big square, the taller period posts on a loose grid, clear of its trees
  const trees = (data.trees ?? []).map((t) => t.at);
  for (const sq of data.squares) {
    if (sq.outline.length < 3 || Math.abs(signedArea(sq.outline)) < 800) continue;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const [x, z] of sq.outline) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
    for (let x = x0 + 9; x < x1; x += 18)
      for (let z = z0 + 9; z < z1; z += 18) {
        const px = x + (hash(sq.id + x) - 0.5) * 4;
        const pz = z + (hash(sq.id * 3.1 + z) - 0.5) * 4;
        if (!inside(sq.outline, px, pz) || !standable(px, pz) || near(px, pz, "period", 11)) continue;
        if (trees.some(([tx, tz]) => Math.hypot(tx - px, tz - pz) < 3)) continue;
        put({ kind: "period", x: px, z: pz, y: 0, n: [0, 1] });
      }
  }
  // every lamp on the ground (or the bridge's deck) where it stands, a hand's breadth over it as the setts are laid
  const ground = setTerrain(data);
  for (const l of lamps) l.y = ground.at(l.x, l.z) + 0.06;
  return lamps;
}

/**
 * The pieces, in a lamp's own frame: x along the wall or kerb, y up from the
 * street, z out from the wall (towards the road) — built of flat-shaded
 * boxes, frusta and bars, each vertex marked iron (0), warm glass (1) or LED
 * (2).
 */
class Kit {
  pos: number[] = [];
  nor: number[] = [];
  glow: number[] = [];

  private tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, glow: number) {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    for (const p of [a, b, c]) {
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.glow.push(glow);
    }
  }

  /**
   * A frustum on a regular polygon of `sides`, radius r0 at y0 and r1 at y1
   * (0 for a point), around (cx, cz); closed top and bottom unless not `caps`.
   */
  frustum(sides: number, cx: number, cz: number, y0: number, r0: number, y1: number, r1: number, glow = 0, caps = true, turn = Math.PI / sides) {
    const ring = (y: number, r: number) =>
      Array.from({ length: sides }, (_, i) => new THREE.Vector3(cx + Math.cos(turn + (i / sides) * Math.PI * 2) * r, y, cz + Math.sin(turn + (i / sides) * Math.PI * 2) * r));
    const A = ring(y0, r0);
    const B = ring(y1, r1);
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (r1 > 0) {
        this.tri(A[i]!, B[j]!, A[j]!, glow);
        this.tri(A[i]!, B[i]!, B[j]!, glow);
      } else this.tri(A[i]!, B[i]!, A[j]!, glow);
    }
    if (caps) {
      const c0 = new THREE.Vector3(cx, y0, cz);
      const c1 = new THREE.Vector3(cx, y1, cz);
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        if (r0 > 0) this.tri(c0, A[i]!, A[j]!, glow);
        if (r1 > 0) this.tri(c1, B[j]!, B[i]!, glow);
      }
    }
  }

  /** An axis-aligned box from (x0, y0, z0) to (x1, y1, z1); `ends` false leaves off its z faces. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, ends = true, glow = 0) {
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const q = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
      this.tri(a, b, c, glow);
      this.tri(a, c, d, glow);
    };
    if (ends) {
      q(v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1)); // +z
      q(v(x1, y0, z0), v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0)); // -z
    }
    q(v(x1, y0, z1), v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1)); // +x
    q(v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0)); // -x
    q(v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), v(x0, y1, z0)); // +y
    q(v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1)); // -y
  }

  /** A bar of square section `t` from p to q (a strut, an arm, a wire). */
  bar(p: THREE.Vector3, q: THREE.Vector3, t: number) {
    const d = new THREE.Vector3().subVectors(q, p);
    const len = d.length();
    if (len < 1e-4) return;
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), d, Math.abs(d.y / len) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).setPosition(p);
    const start = this.pos.length;
    // lookAt turns local -z towards the target, so the box, laid along -z, runs from p to q
    this.box(-t / 2, -t / 2, -len, t / 2, t / 2, 0, false);
    this.transform(m, start);
  }

  /** Move everything from `start` on by `m`. */
  transform(m: THREE.Matrix4, start = 0) {
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const v = new THREE.Vector3();
    for (let i = start; i < this.pos.length; i += 3) {
      v.set(this.pos[i]!, this.pos[i + 1]!, this.pos[i + 2]!).applyMatrix4(m);
      this.pos[i] = v.x;
      this.pos[i + 1] = v.y;
      this.pos[i + 2] = v.z;
      v.set(this.nor[i]!, this.nor[i + 1]!, this.nor[i + 2]!).applyMatrix3(nm).normalize();
      this.nor[i] = v.x;
      this.nor[i + 1] = v.y;
      this.nor[i + 2] = v.z;
    }
  }
}

/**
 * The lantern: a four-sided body of glass, wider at the shoulder, in an iron
 * frame, under a pyramid hood with a finial, over a small iron bottom — the
 * old town's lantern, drawn in a few dozen triangles, `s` times its size.
 */
function lantern(k: Kit, y: number, s = 1) {
  const top = y + 0.27 * s;
  const bot = y - 0.25 * s;
  // glass: the body, a hair inside the frame
  k.frustum(4, 0, 0, bot, 0.13 * s, top, 0.19 * s, 1, false, Math.PI / 4);
  // the frame: a collar under the hood, a band at the foot, and the corner posts
  k.frustum(4, 0, 0, top - 0.02 * s, 0.215 * s, top + 0.04 * s, 0.215 * s, 0, true, Math.PI / 4);
  k.frustum(4, 0, 0, bot - 0.04 * s, 0.15 * s, bot + 0.02 * s, 0.15 * s, 0, true, Math.PI / 4);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    k.bar(new THREE.Vector3(Math.cos(a) * 0.14 * s, bot, Math.sin(a) * 0.14 * s), new THREE.Vector3(Math.cos(a) * 0.2 * s, top, Math.sin(a) * 0.2 * s), 0.025 * s);
  }
  // hood and finial
  k.frustum(4, 0, 0, top + 0.04 * s, 0.25 * s, top + 0.2 * s, 0.06 * s, 0, true, Math.PI / 4);
  k.frustum(6, 0, 0, top + 0.2 * s, 0.035 * s, top + 0.3 * s, 0, 0);
  // the bottom, to a point
  k.frustum(4, 0, 0, bot - 0.04 * s, 0.15 * s, bot - 0.14 * s, 0, 0, true, Math.PI / 4);
}

/** The lane lantern on its wall bracket; the wall is at z = -ARM. */
function wallKit(): Kit {
  const k = new Kit();
  const y = SPEC.wall.h;
  lantern(k, y);
  // the hanger up to the arm
  k.box(-0.015, y + 0.5, -0.015, 0.015, y + 0.66, 0.015);
  // the arm, back to the wall, and its strut below; a wall plate
  const armY = y + 0.66;
  k.box(-0.02, armY, -ARM, 0.02, armY + 0.045, 0.05);
  k.bar(new THREE.Vector3(0, y - 0.05, -ARM + 0.03), new THREE.Vector3(0, armY, -0.25), 0.035);
  // a scroll's worth of curl where strut meets arm, and a finial at the tip
  k.bar(new THREE.Vector3(0, armY, -0.45), new THREE.Vector3(0, armY + 0.14, -0.3), 0.025);
  k.bar(new THREE.Vector3(0, armY + 0.14, -0.3), new THREE.Vector3(0, armY, -0.15), 0.025);
  k.frustum(6, 0, 0.05, armY - 0.02, 0.03, armY + 0.07, 0, 0);
  k.box(-0.09, y - 0.15, -ARM, 0.09, armY + 0.18, -ARM + 0.05);
  return k;
}

/**
 * A cast-iron lantern post: a stepped foot, a tapering shaft, a collar, and
 * the lantern's cradle, the glass at `y`. The low one for squares and parks;
 * the period one, taller and with a bigger lantern, for the roads.
 */
function postKit(y: number, s: number): Kit {
  const k = new Kit();
  lantern(k, y, s);
  const g = y - 0.45 * s; // the cradle's foot
  k.frustum(6, 0, 0, -0.1, 0.2 * s, 0.35 * s, 0.16 * s, 0);
  k.frustum(6, 0, 0, 0.35 * s, 0.11 * s, 0.55 * s, 0.08 * s, 0, false);
  k.frustum(6, 0, 0, 0.55 * s, 0.075 * s, g - 0.1 * s, 0.055 * s, 0, false);
  k.frustum(6, 0, 0, g - 0.1 * s, 0.09 * s, g, 0.09 * s, 0);
  k.frustum(4, 0, 0, g, 0.05 * s, y - 0.29 * s, 0.17 * s, 0, true, Math.PI / 4);
  return k;
}

/** The modern road pole: a slim tapering mast, an arm out over the road, a flat head lit underneath. */
function ledKit(): Kit {
  const k = new Kit();
  const top = SPEC.led.h + 0.15;
  const reach = 1.7;
  k.frustum(6, 0, 0, -0.1, 0.11, top, 0.06, 0);
  k.bar(new THREE.Vector3(0, top - 0.25, 0), new THREE.Vector3(0, top, reach * 0.6), 0.05);
  k.bar(new THREE.Vector3(0, top, 0), new THREE.Vector3(0, top, reach - 0.3), 0.05);
  // the head: a flat grey box, its underside the LED panel
  k.box(-0.17, top - 0.07, reach - 0.35, 0.17, top + 0.04, reach + 0.4);
  k.box(-0.14, top - 0.085, reach - 0.3, 0.14, top - 0.07, reach + 0.35, true, 2);
  return k;
}

/** The catenary lamp: a round shade over a glowing bowl, hung from the wire at its top. */
function catenaryKit(): Kit {
  const k = new Kit();
  const y = SPEC.catenary.h;
  k.frustum(12, 0, 0, y - 0.12, 0.3, y + 0.05, 0.4, 1);
  k.frustum(12, 0, 0, y + 0.05, 0.46, y + 0.1, 0.46, 0);
  k.frustum(12, 0, 0, y + 0.1, 0.46, y + 0.34, 0.1, 0);
  k.frustum(6, 0, 0, y + 0.34, 0.04, y + 0.5, 0.03, 0);
  return k;
}

/** The slim pole that carries a catenary's wire where there is no house. */
function wirePoleKit(h: number): Kit {
  const k = new Kit();
  k.frustum(6, 0, 0, -0.1, 0.13, 0.4, 0.1, 0);
  k.frustum(6, 0, 0, 0.4, 0.085, h + 0.25, 0.06, 0, false);
  k.frustum(6, 0, 0, h + 0.25, 0.07, h + 0.4, 0, 0);
  return k;
}

/** The lamps, poles and wires, one mesh, one material. */
export class StreetLanterns {
  readonly mesh: THREE.Mesh;
  readonly lamps: Lamp[];

  constructor(data: CityData, prepare: (m: THREE.Material) => void = () => {}) {
    const lamps = (this.lamps = placeLanterns(data));
    const kits: Record<Kind, Kit> = { wall: wallKit(), low: postKit(SPEC.low.h, 0.95), period: postKit(SPEC.period.h, 1.4), catenary: catenaryKit(), led: ledKit() };
    // everything not a copy of a kit — the wires and their poles — is built where it stands
    const loose = new Kit();
    const pole = wirePoleKit(SPEC.catenary.h + 1.2);
    const parts: { kit: Kit; m: THREE.Matrix4 }[] = [];
    const frame = (x: number, y: number, z: number, n: XZ) =>
      new THREE.Matrix4().makeBasis(new THREE.Vector3(n[1], 0, -n[0]), new THREE.Vector3(0, 1, 0), new THREE.Vector3(n[0], 0, n[1])).setPosition(x, y, z);
    for (const l of lamps) {
      parts.push({ kit: kits[l.kind], m: frame(l.x, l.y, l.z, l.n) });
      if (!l.wire) continue;
      const hook = new THREE.Vector3(l.x, l.y + SPEC.catenary.h + 0.5, l.z);
      for (const [i, [ex, ez]] of l.wire.ends.entries()) {
        const end = new THREE.Vector3(ex, l.y + l.wire.h, ez);
        // the wire sags to the lamp: two straight runs, the lower one steeper
        const mid = end.clone().lerp(hook, 0.5);
        mid.y -= 0.12;
        loose.bar(end, mid, 0.03);
        loose.bar(mid, hook, 0.03);
        if (l.wire.poles[i]) parts.push({ kit: pole, m: frame(ex, setTerrain(data).at(ex, ez) + 0.06, ez, [1, 0]) });
        else loose.box(ex - 0.06, end.y - 0.1, ez - 0.06, ex + 0.06, end.y + 0.1, ez + 0.06);
      }
    }
    parts.push({ kit: loose, m: new THREE.Matrix4() });

    let size = 0;
    for (const p of parts) size += p.kit.pos.length;
    const pos = new Float32Array(size);
    const nor = new Float32Array(size);
    const glow = new Float32Array(size / 3);
    const nm = new THREE.Matrix3();
    const v = new THREE.Vector3();
    let o = 0;
    for (const { kit, m } of parts) {
      nm.getNormalMatrix(m);
      for (let i = 0; i < kit.pos.length; i += 3) {
        v.set(kit.pos[i]!, kit.pos[i + 1]!, kit.pos[i + 2]!).applyMatrix4(m);
        pos[o + i] = v.x;
        pos[o + i + 1] = v.y;
        pos[o + i + 2] = v.z;
        v.set(kit.nor[i]!, kit.nor[i + 1]!, kit.nor[i + 2]!).applyMatrix3(nm).normalize();
        nor[o + i] = v.x;
        nor[o + i + 1] = v.y;
        nor[o + i + 2] = v.z;
        glow[(o + i) / 3] = kit.glow[i / 3]!;
      }
      o += kit.pos.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    g.setAttribute("aGlow", new THREE.BufferAttribute(glow, 1));
    g.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.45, metalness: 0.6, side: THREE.DoubleSide });
    mat.name = "city-lanterns";
    mat.customProgramCacheKey = () => "city-lanterns";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLamp = world.uLamp;
      shader.uniforms.uLampGlass = { value: LAMP_LIGHT };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aGlow;\nvarying float vGlow;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uLamp;\nuniform vec3 uLampGlass;\nvarying float vGlow;")
        // the glass: pale and a little milky by day, not metal
        .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - min(vGlow, 1.0);")
        .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.52, 0.45), min(vGlow, 1.0));")
        // at night it burns: the lanterns warm, the LED whiter, bright enough for the bloom to take; a far
        // lamp is a few pixels of glass, so it burns brighter with distance and still reads from the air
        .replace(
          "#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\n{ vec3 glass = vGlow > 1.5 ? vec3(0.95, 0.93, 0.88) * 1.4 : uLampGlass * vec3(1.0, 0.74, 0.42);\n" +
            "totalEmissiveRadiance += glass * min(vGlow, 1.0) * uLamp * 5.0 * clamp(length(vViewPosition) / 40.0, 1.0, 3.0); }",
        );
    };
    prepare(mat);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.name = "gamla-stan:lanterns";
    this.mesh.receiveShadow = true;
    // too small to matter to the sun's shadow, and a cascade draw each
    this.mesh.castShadow = false;

    const lights: LightSpec[] = lamps.map((l) => {
      const s = SPEC[l.kind];
      // the LED head is out over the road, not over its mast
      const out = l.kind === "led" ? 1.7 : 0;
      return { x: l.x + l.n[0] * out, z: l.z + l.n[1] * out, h: l.y + s.h, reach: s.reach, power: s.power, color: s.color };
    });
    bakeLampMap(lights);
  }

  /**
   * Everything of the lights that stands on the street, for the physics
   * (physics/furniture.ts): the lantern posts, the LED masts and the wire poles,
   * each as its shaft's radius (a little over the drawn shaft's, for its foot)
   * and its height. The wall brackets and the wires are overhead and left out.
   */
  get posts(): { x: number; z: number; y: number; r: number; h: number }[] {
    const out: { x: number; z: number; y: number; r: number; h: number }[] = [];
    for (const l of this.lamps) {
      if (l.kind === "low" || l.kind === "period" || l.kind === "led") out.push({ x: l.x, z: l.z, y: l.y, r: POST_RADIUS[l.kind], h: SPEC[l.kind].h });
      if (l.wire) l.wire.ends.forEach(([x, z], i) => l.wire!.poles[i] && out.push({ x, z, y: l.y, r: 0.11, h: l.wire!.h }));
    }
    return out;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** the posts' shafts, as the kits draw them (their feet are wider, and knee-high) */
const POST_RADIUS = { low: 0.14, period: 0.18, led: 0.11 };
