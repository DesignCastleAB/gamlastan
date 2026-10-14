import * as THREE from "three";

/**
 * The roofscape's detail, built into the city's merged meshes (city/osm-city.ts):
 * dormers on the street slopes, chimney stacks on the ridges, stepped and
 * curved gable fronts, the churches' spires and the domes. Every piece is
 * plain triangles pushed into a material's accumulator — a roof's dormer into
 * the roof and the walls, a chimney into the plaster — so the detail costs no
 * draw call of its own. Everything is chosen by the building's seed, so the
 * town is the same town every time.
 *
 * Space: metres, +x east, -z north, as the city.
 */
type XZ = [number, number];
type Wall3 = [number, number, number];

/** What the pieces are pushed into: the city's per-material accumulator (osm-city.ts `Acc`). */
export interface Sink {
  vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, mx?: number, my?: number, wall?: Wall3): void;
}

const UP = new THREE.Vector3(0, 1, 0);
/** fract(sin(n) * 43758.5453), as the city and its wall shader compute it */
export const hash = (n: number) => {
  const s = Math.sin(n) * 43758.5453;
  return s - Math.floor(s);
};

/** the lime-wash a gable's coping and a chimney's cap are picked out in */
export const COPING = new THREE.Color(0.86, 0.83, 0.76);
const FLUE = new THREE.Color(0.18, 0.17, 0.16);

/**
 * Stortorget's houses: the square's famous fronts, in the warm lime colours
 * they are painted — oxblood, rust, orange, ochre — rather than the town's
 * paler tints (city/osm-city.ts `plaster`).
 */
export const WARM = ["#9e3b2a", "#b5532f", "#c8742f", "#cf9440", "#d6ad5a", "#a8472f"].map((c) => new THREE.Color(c));

export function pointInPolygon(x: number, z: number, poly: readonly XZ[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function signedArea(poly: readonly XZ[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
}

/** the average of the outline's corners: where a house's own chimney would stand */
export function cornerMean(poly: readonly XZ[]): XZ {
  let x = 0;
  let z = 0;
  for (const p of poly) {
    x += p[0];
    z += p[1];
  }
  return [x / poly.length, z / poly.length];
}

/** A flat polygon: `pts` round its edge, `flat` the same points in its own plane; wound to face `normal`. */
function polygon(sink: Sink, pts: THREE.Vector3[], flat: XZ[], normal: THREE.Vector3, uv: XZ[], col: THREE.Color, meters?: XZ[], wall?: Wall3) {
  const tris = THREE.ShapeUtils.triangulateShape(
    flat.map(([x, y]) => new THREE.Vector2(x, y)),
    [],
  );
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  for (const t of tris) {
    const [i0, i1, i2] = t as [number, number, number];
    e1.subVectors(pts[i1]!, pts[i0]!);
    e2.subVectors(pts[i2]!, pts[i0]!);
    const order = e1.cross(e2).dot(normal) < 0 ? [i0, i2, i1] : [i0, i1, i2];
    for (const i of order) sink.vert(pts[i]!, normal, uv[i]![0], uv[i]![1], col, meters?.[i]?.[0] ?? 0, meters?.[i]?.[1] ?? 0, wall);
  }
}

/** A quad (or any convex ring) as a fan, wound to face `normal`. */
function fan(sink: Sink, pts: THREE.Vector3[], normal: THREE.Vector3, uv: XZ[], col: THREE.Color, wall?: Wall3) {
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  for (let k = 1; k + 1 < pts.length; k++) {
    e1.subVectors(pts[k]!, pts[0]!);
    e2.subVectors(pts[k + 1]!, pts[0]!);
    const order = e1.cross(e2).dot(normal) < 0 ? [0, k + 1, k] : [0, k, k + 1];
    for (const i of order) sink.vert(pts[i]!, normal, uv[i]![0], uv[i]![1], col, 0, 0, wall);
  }
}

/* ---- gables --------------------------------------------------------------------- */

/**
 * A crow-stepped gable's silhouette over a front `L` wide: `steps` steps up
 * each side to a crown `h` high — [u, v] from (0, 0) round the top to (L, 0).
 */
export function steppedProfile(L: number, h: number, steps: number): XZ[] {
  const crown = Math.min(1.0, L * 0.2);
  const sw = (L / 2 - crown / 2) / steps;
  const sr = h / (steps + 1);
  const out: XZ[] = [[0, 0]];
  for (let i = 0; i < steps; i++) out.push([i * sw, (i + 1) * sr], [(i + 1) * sw, (i + 1) * sr]);
  out.push([steps * sw, h], [L - steps * sw, h]);
  for (let i = steps - 1; i >= 0; i--) out.push([L - (i + 1) * sw, (i + 1) * sr], [L - i * sw, (i + 1) * sr]);
  out.push([L, 0]);
  return out;
}

/**
 * A curved (Dutch) gable's silhouette: rounded shoulders swelling up from the
 * eaves to a neck with upright sides, and a segmental arch over the top.
 */
export function curvedProfile(L: number, h: number): XZ[] {
  const x1 = L * 0.27;
  const h0 = h * 0.16;
  const y1 = h * 0.56;
  const y2 = h * 0.8;
  const left: XZ[] = [[0, 0]];
  for (let k = 0; k <= 6; k++) {
    const th = (k / 6) * (Math.PI / 2);
    left.push([x1 * (1 - Math.cos(th)), h0 + (y1 - h0) * Math.sin(th)]);
  }
  // a little ledge where the shoulder meets the neck
  left.push([x1 + 0.12, y1], [x1 + 0.12, y1 + 0.1], [x1, y1 + 0.1], [x1, y2]);
  for (let k = 1; k <= 6; k++) {
    const ph = (k / 6) * (Math.PI / 2);
    left.push([x1 + (L / 2 - x1) * (1 - Math.cos(ph)), y2 + (h - y2) * Math.sin(ph)]);
  }
  const right = left
    .slice(0, -1)
    .reverse()
    .map(([u, v]): XZ => [L - u, v]);
  return [...left, ...right];
}

export interface GableFront {
  /** the wall's ends at its top, in order along the outline; `out` its outward normal */
  a: XZ;
  b: XZ;
  out: XZ;
  /** the wall top the gable stands on, and the ground the windows count from */
  y: number;
  ground: number;
  profile: XZ[];
  tint: THREE.Color;
  /** the window grid of the wall below (osm-city.ts `wallAttr`) and its first bay's offset; null: a blind gable */
  windows: { storey: number; seed: number; margin: number } | null;
}

/**
 * A gable front standing on its wall: the silhouette extruded 0.35 m back into
 * the house — the face in the wall's plaster, with the wall's own windows
 * carried up into it where one fits; the steps' treads (or the curves) coped
 * in lime-washed stone.
 */
export function gableFront(walls: Sink, coping: Sink, g: GableFront) {
  const depth = 0.35;
  const L = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]);
  if (L < 1) return;
  const dir = new THREE.Vector3((g.b[0] - g.a[0]) / L, 0, (g.b[1] - g.a[1]) / L);
  const out = new THREE.Vector3(g.out[0], 0, g.out[1]);
  const P = (u: number, v: number, back = 0) => new THREE.Vector3(g.a[0] + dir.x * u - out.x * back, g.y + v, g.a[1] + dir.z * u - out.z * back);
  const prof = g.profile;
  const front = prof.map(([u, v]) => P(u, v));
  const back = prof.map(([u, v]) => P(u, v, depth));
  const uv = prof.map(([u, v]): XZ => [u, g.y + v]);
  const wt = g.y - g.ground;
  const w = g.windows;
  // the wall's windows run on up: one more storey of them, and no higher (the shader stops 0.7 m under its top)
  const attr: Wall3 = w ? [w.storey, wt + w.storey + 0.8, w.seed] : [0, 0, 0];
  const meters = prof.map(([u, v]): XZ => [u - (w?.margin ?? 0), wt + v]);
  polygon(walls, front, prof, out, uv, g.tint, meters, attr);
  polygon(walls, back, prof, out.clone().negate(), uv, g.tint, undefined, [0, 0, w?.seed ?? 0]);
  // the edges round the top: treads and curves coped, risers in plaster
  let along = 0;
  for (let i = 0; i + 1 < prof.length; i++) {
    const [u0, v0] = prof[i]!;
    const [u1, v1] = prof[i + 1]!;
    const len = Math.hypot(u1 - u0, v1 - v0);
    if (len < 1e-3) continue;
    // outward in the gable's plane, for a silhouette running clockwise over the top
    const nu = -(v1 - v0) / len;
    const nv = (u1 - u0) / len;
    const nrm = dir.clone().multiplyScalar(nu).addScaledVector(UP, nv).normalize();
    const cope = nv > 0.3;
    const lift = cope ? 0.06 : 0;
    // the coping stands a hand proud of the face, front and back
    const q = [P(u0, v0 + lift, -0.05 * +cope), P(u1, v1 + lift, -0.05 * +cope), P(u1, v1 + lift, depth + 0.05 * +cope), P(u0, v0 + lift, depth + 0.05 * +cope)];
    const quv: XZ[] = [
      [along, 0],
      [along + len, 0],
      [along + len, depth],
      [along, depth],
    ];
    fan(cope ? coping : walls, q, nrm, quv, cope ? COPING : g.tint, [0, 0, w?.seed ?? 0]);
    if (cope) {
      // the coping's lip, a hand deep, on the front
      const lip = [P(u0, v0 - 0.02, -0.05), P(u1, v1 - 0.02, -0.05), P(u1, v1 + lift, -0.05), P(u0, v0 + lift, -0.05)];
      fan(coping, lip, out, quv, COPING);
    }
    along += len;
  }
}

export interface Run {
  a: XZ;
  b: XZ;
  out: XZ;
  len: number;
  /** the outline edges it covers */
  edges: number[];
}

/**
 * A building's fronts: runs of consecutive outline edges, near enough in
 * line, that all face a street or a square (`faces` asks of a point 3 m out).
 */
export function frontRuns(poly: readonly XZ[], faces: (x: number, z: number) => boolean): Run[] {
  const n = poly.length;
  const ccw = signedArea(poly) > 0;
  const edge = poly.map(([x1, z1], i) => {
    const [x2, z2] = poly[(i + 1) % n]!;
    const len = Math.hypot(x2 - x1, z2 - z1) || 1e-6;
    const ox = ((z2 - z1) / len) * (ccw ? 1 : -1);
    const oz = (-(x2 - x1) / len) * (ccw ? 1 : -1);
    return { len, ang: Math.atan2(z2 - z1, x2 - x1), face: faces((x1 + x2) / 2 + ox * 3, (z1 + z2) / 2 + oz * 3) };
  });
  const joins = (i: number) => {
    const p = edge[(i - 1 + n) % n]!;
    const e = edge[i]!;
    let d = Math.abs(e.ang - p.ang);
    if (d > Math.PI) d = 2 * Math.PI - d;
    return p.face && e.face && d < (15 * Math.PI) / 180;
  };
  let start = -1;
  for (let i = 0; i < n; i++) if (edge[i]!.face && !joins(i)) start = i;
  if (start < 0) return [];
  const runs: Run[] = [];
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (!edge[i]!.face) continue;
    if (!joins(i) || !runs.length) runs.push({ a: poly[i]!, b: poly[i]!, out: [0, 0], len: 0, edges: [] });
    const r = runs[runs.length - 1]!;
    r.edges.push(i);
    r.b = poly[(i + 1) % n]!;
  }
  for (const r of runs) {
    const dx = r.b[0] - r.a[0];
    const dz = r.b[1] - r.a[1];
    r.len = Math.hypot(dx, dz);
    const s = ccw ? 1 : -1;
    r.out = r.len > 0 ? [(dz / r.len) * s, (-dx / r.len) * s] : [0, 0];
  }
  return runs.filter((r) => r.len > 0.5);
}

/** how far the house runs back from a front: its depth behind that wall */
export function depthBehind(poly: readonly XZ[], r: Run) {
  let d = 0;
  for (const [x, z] of poly) d = Math.max(d, -((x - r.a[0]) * r.out[0] + (z - r.a[1]) * r.out[1]));
  return d;
}

/* ---- dormers ---------------------------------------------------------------------- */

/** One pitched roof face: its eave from `a` to `b`, rising `k` metres per metre in along `inward`, over `outline` (xz). */
export interface Slope {
  a: XZ;
  b: XZ;
  inward: XZ;
  k: number;
  /** the height of the eave */
  top: number;
  outline: XZ[];
}

/**
 * Dormers along a street slope: small gabled windows standing on the roof,
 * one over every other bay of the wall below, set back from the eave; each
 * only where it sits wholly inside its face and under the ridge. The face in
 * the wall's plaster, its window drawn by the wall shader (a storey `H` tall,
 * one bay centred on it), cheeks in plaster, its little roof in the roof's.
 */
export function dormers(roof: Sink, walls: Sink, s: Slope, o: { rc: THREE.Color; tint: THREE.Color; seed: number; bay: number }) {
  const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  if (len < 2.6 || s.k < 0.38) return 0;
  const dir: XZ = [(s.b[0] - s.a[0]) / len, (s.b[1] - s.a[1]) / len];
  const H = s.k >= 0.75 ? 2.0 : 1.7;
  const w = s.k >= 0.75 ? 1.8 : 1.6;
  const g = w * 0.42;
  const t0 = 0.9;
  const t1 = t0 + H / s.k;
  const t2 = t0 + (H + g) / s.k;
  const inFace = (sv: number, t: number) => pointInPolygon(s.a[0] + dir[0] * sv + s.inward[0] * t, s.a[1] + dir[1] * sv + s.inward[1] * t, s.outline);
  const fits = (sm: number) =>
    inFace(sm - w / 2 - 0.35, t0 - 0.3) &&
    inFace(sm + w / 2 + 0.35, t0 - 0.3) &&
    inFace(sm - w / 2 - 0.35, t1 + 0.3) &&
    inFace(sm + w / 2 + 0.35, t1 + 0.3) &&
    inFace(sm, t2 + 0.5);
  // the bays of the wall below, centred on the eave as the wall centres them
  const bays = Math.floor(len / o.bay);
  if (bays < 1) return 0;
  const margin = (len - bays * o.bay) / 2;
  const parity = hash(o.seed * 4.7) < 0.5 ? 0 : 1;
  const picks: number[] = [];
  for (let j = 0; j < bays; j++) {
    if (bays >= 3 ? (j + parity) % 2 : bays === 2 ? j !== parity : false) continue;
    picks.push(margin + (j + 0.5) * o.bay);
  }
  // the dormer's window: a seed of its own, small enough that the shader's hash of it matches ours
  const dseed = 0.5 + Math.floor(hash(o.seed * 7.1) * 8);
  const bayD = 2.4 + hash(dseed) * 0.4;
  const wall: Wall3 = [H, 4 + 2 * H + 0.6, dseed];
  const W = (sv: number, t: number, y: number) => new THREE.Vector3(s.a[0] + dir[0] * sv + s.inward[0] * t, y, s.a[1] + dir[1] * sv + s.inward[1] * t);
  const D = new THREE.Vector3(dir[0], 0, dir[1]);
  const outN = new THREE.Vector3(-s.inward[0], 0, -s.inward[1]);
  let made = 0;
  for (const sm of picks) {
    if (!fits(sm)) continue;
    const s0 = sm - w / 2;
    const s1 = sm + w / 2;
    const y0 = s.top + s.k * t0;
    const sink = 0.25;
    // the face: a pentagon, its foot sunk into the roof
    const face: [number, number][] = [
      [s0, y0 - sink],
      [s1, y0 - sink],
      [s1, y0 + H],
      [sm, y0 + H + g],
      [s0, y0 + H],
    ];
    polygon(
      walls,
      face.map(([sv, y]) => W(sv, t0, y)),
      face,
      outN,
      face.map(([sv, y]): XZ => [sv, y]),
      o.tint,
      face.map(([sv, y]): XZ => [bayD / 2 + sv - sm, 4 + H + (y - y0)]),
      wall,
    );
    // the cheeks: triangles from the face back to where the roof meets the dormer's eave
    for (const [sv, side] of [
      [s0, -1],
      [s1, 1],
    ] as const) {
      const tri = [W(sv, t0, y0 - sink), W(sv, t0, y0 + H), W(sv, t1, y0 + H)];
      fan(walls, tri, D.clone().multiplyScalar(side), [
        [t0, y0 - sink],
        [t0, y0 + H],
        [t1, y0 + H],
      ], o.tint, [0, 0, dseed]);
    }
    // its roof: two slopes from little eaves (a hand over the cheeks, a quarter metre over the face) to the ridge, back into the roof
    const slp = g / (w / 2);
    const ov = 0.14;
    const yE = y0 + H - ov * slp;
    const tE = t0 + (H - ov * slp) / s.k;
    const hyp = Math.sqrt(1 + slp * slp);
    for (const side of [-1, 1] as const) {
      const se = sm + side * (w / 2 + ov);
      const q = [W(se, t0 - 0.25, yE), W(sm, t0 - 0.25, y0 + H + g), W(sm, t2, y0 + H + g), W(se, tE, yE)];
      const nrm = D.clone().multiplyScalar(side * slp).add(UP).normalize();
      fan(roof, q, nrm, [
        [t0 - 0.25, 0],
        [t0 - 0.25, (w / 2 + ov) * hyp],
        [t2, (w / 2 + ov) * hyp],
        [tE, 0],
      ], o.rc);
    }
    made++;
  }
  return made;
}

/* ---- chimneys --------------------------------------------------------------------- */

/**
 * A chimney stack: a plastered (or brick) box from inside the roof to a metre
 * and more over the ridge, turned to the ridge, a stone cap over it and the
 * flue's black mouth in the cap.
 */
export function chimney(stack: Sink, cap: Sink, at: XZ, along: XZ, y0: number, y1: number, tint: THREE.Color, seed: number) {
  const hw = 0.3 + hash(seed * 2.3) * 0.12;
  const hd = 0.45 + hash(seed * 3.7) * 0.25;
  box(stack, at, along, hw, hd, y0, y1, tint, seed, false);
  box(cap, at, along, hw + 0.08, hd + 0.08, y1, y1 + 0.13, COPING, seed, true);
  // the flue: a dark square on the cap
  const t: XZ = [-along[1], along[0]];
  const f = 0.16;
  const p = (sa: number, sb: number) => new THREE.Vector3(at[0] + along[0] * sa + t[0] * sb, y1 + 0.135, at[1] + along[1] * sa + t[1] * sb);
  fan(cap, [p(-f, -f), p(f, -f), p(f, f), p(-f, f)], UP, [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ], FLUE);
}

function box(sink: Sink, at: XZ, along: XZ, hw: number, hd: number, y0: number, y1: number, col: THREE.Color, seed: number, top: boolean) {
  const t: XZ = [-along[1], along[0]];
  const c = (sa: number, sb: number, y: number) => new THREE.Vector3(at[0] + along[0] * sa + t[0] * sb, y, at[1] + along[1] * sa + t[1] * sb);
  const corners: [number, number][] = [
    [-hd, -hw],
    [hd, -hw],
    [hd, hw],
    [-hd, hw],
  ];
  let u = 0;
  for (let i = 0; i < 4; i++) {
    const [a0, b0] = corners[i]!;
    const [a1, b1] = corners[(i + 1) % 4]!;
    const mid = c((a0 + a1) / 2, (b0 + b1) / 2, 0);
    const nrm = new THREE.Vector3(mid.x - at[0], 0, mid.z - at[1]).normalize();
    const len = Math.hypot(a1 - a0, b1 - b0) * 1;
    fan(sink, [c(a0, b0, y0), c(a1, b1, y0), c(a1, b1, y1), c(a0, b0, y1)], nrm, [
      [u, y0],
      [u + len, y0],
      [u + len, y1],
      [u, y1],
    ], col, [0, 0, seed]);
    u += len;
  }
  if (top)
    fan(sink, corners.map(([a0, b0]) => c(a0, b0, y1)), UP, corners.map(([a0, b0]): XZ => [a0, b0]), col);
}

/* ---- spires and domes --------------------------------------------------------------------- */

/**
 * A spire: every edge of the outline pitched up to one point over its middle,
 * as steep as the mapped height makes it — a church's octagonal needle, which
 * the skeleton roof's 55° would cut down to a stump — with a slender iron
 * finial on the point.
 */
export function spire(roof: Sink, poly: readonly XZ[], top: number, apexY: number, rc: THREE.Color, finial: Sink | null) {
  const [cx, cz] = cornerMean(poly);
  const apex = new THREE.Vector3(cx, apexY, cz);
  for (let i = 0; i < poly.length; i++) {
    const A = new THREE.Vector3(poly[i]![0], top, poly[i]![1]);
    const B = new THREE.Vector3(poly[(i + 1) % poly.length]![0], top, poly[(i + 1) % poly.length]![1]);
    const nrm = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(apex, A)).normalize();
    if (nrm.y < 0) nrm.negate();
    const len = A.distanceTo(B);
    const slant = apex.distanceTo(A.clone().lerp(B, 0.5));
    fan(roof, [A, B, apex], nrm, [
      [0, 0],
      [len, 0],
      [len / 2, slant],
    ], rc);
  }
  if (finial && apexY - top > 12) {
    const h = Math.min(4, (apexY - top) * 0.08);
    box(finial, [cx, cz], [1, 0], 0.09, 0.09, apexY - 0.6, apexY + h, rc, 0, true);
    // the orb, as a small lantern of two stacked boxes
    box(finial, [cx, cz], [Math.SQRT1_2, Math.SQRT1_2], 0.28, 0.28, apexY + h * 0.35, apexY + h * 0.35 + 0.5, rc, 0, true);
  }
}

/**
 * A dome over the outline: the outline drawn in towards its middle ring by
 * ring as it rises on a quarter ellipse — round over a round tower, a
 * cloister vault over a square one — with a small lantern on the crown.
 */
export function dome(roof: Sink, poly: readonly XZ[], top: number, rise: number, rc: THREE.Color) {
  const [cx, cz] = cornerMean(poly);
  const rings = 8;
  const n = poly.length;
  const R = poly.map(([x, z]) => Math.hypot(x - cx, z - cz) || 1);
  const perim: number[] = [0];
  for (let i = 0; i < n; i++) perim.push(perim[i]! + Math.hypot(poly[(i + 1) % n]![0] - poly[i]![0], poly[(i + 1) % n]![1] - poly[i]![1]));
  const Rm = R.reduce((s, r) => s + r, 0) / n;
  const at = (i: number, j: number) => {
    const th = (j / rings) * (Math.PI / 2);
    const [x, z] = poly[i % n]!;
    const r = R[i % n]!;
    const ex = (x - cx) / r;
    const ez = (z - cz) / r;
    const p = new THREE.Vector3(cx + (x - cx) * Math.cos(th), top + rise * Math.sin(th), cz + (z - cz) * Math.cos(th));
    // the ellipsoid's normal: (cos θ / r, sin θ / rise), outward and up
    const nr = Math.cos(th) / r;
    const ny = Math.sin(th) / Math.max(rise, 0.1);
    const nrm = new THREE.Vector3(ex * nr, ny, ez * nr).normalize();
    return { p, nrm, u: perim[i]! * Math.cos(th), v: th * (Rm + rise) * 0.5 };
  };
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const face = new THREE.Vector3();
  for (let j = 0; j < rings; j++)
    for (let i = 0; i < n; i++) {
      const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      // wind by the face: outward is away from the axis and up
      e1.subVectors(q[1]!.p, q[0]!.p);
      e2.subVectors(q[3]!.p, q[0]!.p);
      face.crossVectors(e1, e2);
      const mid = q[0]!.p.clone().add(q[2]!.p).multiplyScalar(0.5);
      const flip = face.dot(new THREE.Vector3(mid.x - cx, (mid.y - top) * 0.5 + 0.01, mid.z - cz)) < 0;
      const tris = j === rings - 1 ? [[0, 1, 2]] : [[0, 1, 2], [0, 2, 3]];
      for (const tri of tris) {
        const order = flip ? [tri[0]!, tri[2]!, tri[1]!] : tri;
        for (const k of order) roof.vert(q[k]!.p, q[k]!.nrm, q[k]!.u, q[k]!.v, rc);
      }
    }
  // the lantern on the crown
  if (Rm > 2.5) {
    const lr = Math.min(0.9, Rm * 0.16);
    box(roof, [cx, cz], [1, 0], lr, lr, top + rise - 0.2, top + rise + lr * 1.6, rc, 0, true);
    spireTip(roof, cx, cz, top + rise + lr * 1.6, lr * 1.2, lr * 2.2, rc);
  }
}

/** a little four-sided point, for a lantern's roof */
function spireTip(roof: Sink, cx: number, cz: number, y: number, r: number, h: number, rc: THREE.Color) {
  const sq: XZ[] = [
    [cx - r, cz - r],
    [cx + r, cz - r],
    [cx + r, cz + r],
    [cx - r, cz + r],
  ];
  spire(roof, sq, y, y + h, rc, null);
}
