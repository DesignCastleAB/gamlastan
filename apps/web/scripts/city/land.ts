/**
 * Where an area's land is (scripts/city/osm-build.ts).
 *
 * The engine lays its ground on closed outlines (`islands` in the world file):
 * everything inside one is land with a quay round it, everything else water.
 * An area gives them in one of two ways (world/areas.json):
 *
 * - `islands`: OpenStreetMap's own islands, by name — cut to the area's box
 *   where one runs past it (Södermalm asked for by its northern shore);
 * - `mainland`: the box itself, less the water. The sea is where OpenStreetMap's
 *   coastline says it is (land lies to the left of a coastline way), the lakes
 *   and rivers are its `natural=water` areas.
 *
 * Space: metres, +x east, -z north, as the rest of the build.
 */
import polygonClipping from "polygon-clipping";

export type XZ = [number, number];
/** x0 < x1 (west, east), z0 < z1 (north, south) */
export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}
/** water inside the land smaller than this, m², is left as ground */
const POND = 2500;

type Poly = XZ[][];
type Multi = Poly[];

export function area(poly: XZ[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
}

const key = (p: XZ) => `${p[0]},${p[1]}`;
const same = (a: XZ, b: XZ) => a[0] === b[0] && a[1] === b[1];
const closed = (r: XZ[]): XZ[] => (r.length && same(r[0]!, r.at(-1)!) ? r : [...r, r[0]!]);
const rectRing = (r: Rect): XZ[] => [[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1], [r.x0, r.z0]];
const within = (p: XZ, r: Rect, tol = 0) => p[0] >= r.x0 - tol && p[0] <= r.x1 + tol && p[1] >= r.z0 - tol && p[1] <= r.z1 + tol;

const onEdge = (p: XZ, r: Rect) => within(p, r, 1e-9) && !(p[0] > r.x0 + 1e-9 && p[0] < r.x1 - 1e-9 && p[1] > r.z0 + 1e-9 && p[1] < r.z1 - 1e-9);

/** Does this outline run past the box anywhere? */
export function pastRect(outline: XZ[], r: Rect): boolean {
  return outline.some((p) => !within(p, r));
}

/**
 * Join ways end to end into closed rings, whichever way each is drawn (a
 * multipolygon's members). Ways that never close are left out: `open` counts them.
 */
export function assembleRings(ways: XZ[][]): { rings: XZ[][]; open: number } {
  const rings: XZ[][] = [];
  const left: XZ[][] = [];
  for (const w of ways) {
    if (w.length < 2) continue;
    if (same(w[0]!, w.at(-1)!)) {
      if (w.length > 3) rings.push(w.slice(0, -1));
    } else left.push(w);
  }
  // every loose end, by its point
  const ends = new Map<string, number[]>();
  const note = (i: number) => {
    for (const p of [left[i]![0]!, left[i]!.at(-1)!]) {
      const k = key(p);
      let l = ends.get(k);
      if (!l) ends.set(k, (l = []));
      l.push(i);
    }
  };
  left.forEach((_, i) => note(i));
  const used = new Uint8Array(left.length);
  let open = 0;
  for (let i = 0; i < left.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const cur = [...left[i]!];
    for (;;) {
      if (same(cur[0]!, cur.at(-1)!)) break;
      const j = (ends.get(key(cur.at(-1)!)) ?? []).find((n) => !used[n]);
      if (j === undefined) break;
      used[j] = 1;
      const s = left[j]!;
      if (same(s[0]!, cur.at(-1)!)) for (let k = 1; k < s.length; k++) cur.push(s[k]!);
      else for (let k = s.length - 2; k >= 0; k--) cur.push(s[k]!);
    }
    if (same(cur[0]!, cur.at(-1)!) && cur.length > 3) rings.push(cur.slice(0, -1));
    else open++;
  }
  return { rings, open };
}

/** Join directed ways (a coastline's) head to tail, keeping each one's direction. */
export function chainWays(ways: XZ[][]): XZ[][] {
  const starts = new Map<string, number>();
  ways.forEach((w, i) => w.length > 1 && starts.set(key(w[0]!), i));
  const hasPrev = new Set<number>();
  for (const w of ways) {
    if (w.length < 2) continue;
    const n = starts.get(key(w.at(-1)!));
    if (n !== undefined) hasPrev.add(n);
  }
  const used = new Uint8Array(ways.length);
  const chains: XZ[][] = [];
  const run = (i: number) => {
    const cur = [...ways[i]!];
    used[i] = 1;
    for (;;) {
      const n = starts.get(key(cur.at(-1)!));
      if (n === undefined || used[n]) break;
      used[n] = 1;
      for (let k = 1; k < ways[n]!.length; k++) cur.push(ways[n]![k]!);
    }
    chains.push(cur);
  };
  // open chains from their heads first, then what is left is rings
  ways.forEach((w, i) => w.length > 1 && !hasPrev.has(i) && run(i));
  ways.forEach((w, i) => w.length > 1 && !used[i] && run(i));
  return chains;
}

/** A polyline cut to the box: the runs inside it, each marked with whether it comes in and goes out through the edge. */
function clipLine(line: XZ[], r: Rect): { pts: XZ[]; enters: boolean; exits: boolean }[] {
  const out: { pts: XZ[]; enters: boolean; exits: boolean }[] = [];
  let cur: { pts: XZ[]; enters: boolean; exits: boolean } | null = null;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1]!;
    const [bx, bz] = line[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    // Liang–Barsky
    let t0 = 0;
    let t1 = 1;
    let miss = false;
    for (const [p, q] of [[-dx, ax - r.x0], [dx, r.x1 - ax], [-dz, az - r.z0], [dz, r.z1 - az]] as [number, number][]) {
      if (p === 0) {
        if (q < 0) miss = true;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (miss || t0 > t1) {
      cur = null;
      continue;
    }
    const a: XZ = [ax + dx * t0, az + dz * t0];
    const b: XZ = [ax + dx * t1, az + dz * t1];
    if (!cur) {
      // in through the edge, or begun on it; a chain that begins inside the box has no way in
      cur = { pts: [a], enters: t0 > 0 || onEdge(a, r), exits: false };
      out.push(cur);
    }
    if (!same(cur.pts.at(-1)!, b)) cur.pts.push(b);
    if (t1 < 1 || (i === line.length - 1 && onEdge(b, r))) {
      cur.exits = true;
      cur = null;
    }
  }
  return out.filter((p) => p.pts.length > 1);
}

/**
 * The land of a box of the mainland.
 *
 * `coast` are OpenStreetMap's coastline ways as drawn (land to the left as one
 * walks them, seen with north up), `water` the lakes and rivers as polygons
 * with their islands as holes, `landHint` points known to be dry (the middles
 * of the box's buildings): with no coast crossing the box they say whether the
 * box is land with islands off it or sea with islands in it.
 */
export function mainlandLand(r: Rect, coast: XZ[][], water: { outer: XZ[][]; inner: XZ[][] }, landHint: XZ[] = []): { outlines: XZ[][]; holes: number; loose: number } {
  const W = r.x1 - r.x0;
  const H = r.z1 - r.z0;
  const P = 2 * (W + H);
  // along the box's edge, the way that keeps the land on the left: seen north-up that is anticlockwise —
  // from the south-west corner east, north up the east side, west along the north, south down the west
  const along = (p: XZ): number => {
    const e = 1e-6;
    if (Math.abs(p[1] - r.z1) < e) return p[0] - r.x0;
    if (Math.abs(p[0] - r.x1) < e) return W + (r.z1 - p[1]);
    if (Math.abs(p[1] - r.z0) < e) return W + H + (r.x1 - p[0]);
    return 2 * W + H + (p[1] - r.z0);
  };
  const corners: [number, XZ][] = [[W, [r.x1, r.z1]], [W + H, [r.x1, r.z0]], [2 * W + H, [r.x0, r.z0]], [P, [r.x0, r.z1]]];

  const chains = chainWays(coast);
  const islands: XZ[][] = [];
  const pieces: { pts: XZ[]; sIn: number; sOut: number }[] = [];
  let loose = 0;
  for (const c of chains) {
    if (c.length > 3 && same(c[0]!, c.at(-1)!) && !pastRect(c, r)) {
      islands.push(c.slice(0, -1));
      continue;
    }
    // a ring that crosses the box is walked from a point outside it, so no run inside is cut in two
    let line = c;
    if (c.length > 3 && same(c[0]!, c.at(-1)!)) {
      const k = c.findIndex((p) => !within(p, r));
      if (k > 0) line = [...c.slice(k, -1), ...c.slice(0, k + 1)];
    }
    for (const run of clipLine(line, r)) {
      if (run.enters && run.exits) pieces.push({ pts: run.pts, sIn: along(run.pts[0]!), sOut: along(run.pts.at(-1)!) });
      else loose++;
    }
  }

  const polys: Multi = [];
  const used = new Uint8Array(pieces.length);
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const ring: XZ[] = [];
    let cur = i;
    for (let guard = 0; guard <= pieces.length; guard++) {
      used[cur] = 1;
      ring.push(...pieces[cur]!.pts);
      // on along the edge to the nearest way back in
      const from = pieces[cur]!.sOut;
      let next = i;
      let best = Infinity;
      pieces.forEach((p, k) => {
        if (used[k] && k !== i) return;
        const d = (p.sIn - from + P) % P;
        if (d < best) {
          best = d;
          next = k;
        }
      });
      // round the corners passed on the way, in the order they come
      const turn = (s: number) => (s - from + P) % P;
      for (const [, c] of corners.filter(([s]) => turn(s) > 0 && turn(s) < best).sort((a, b) => turn(a[0]) - turn(b[0]))) ring.push(c);
      if (next === i) break;
      cur = next;
    }
    if (ring.length > 2) polys.push([closed(ring)]);
  }

  const box: Poly = [rectRing(r)];
  if (!pieces.length) {
    // no coast through the box: it is all land, unless everything known to be dry stands on the islands in it
    const offIslands = landHint.filter((p) => within(p, r) && !islands.some((i) => inPoly(p, i))).length;
    if (!islands.length || !landHint.length || offIslands > 0) polys.push(box);
  }
  for (const i of islands) polys.push([closed(i)]);

  let land: Multi = polys.length ? polygonClipping.union(polys[0]!, ...polys.slice(1)) : [];
  land = land.length ? polygonClipping.intersection(land, box) : [];
  const lakes: Multi = water.outer.filter((o) => o.length > 2).map((o) => [closed(o)]);
  if (land.length && lakes.length) {
    let wet = polygonClipping.intersection(polygonClipping.union(lakes[0]!, ...lakes.slice(1)), box);
    const dry: Multi = water.inner.filter((o) => o.length > 2).map((o) => [closed(o)]);
    if (wet.length && dry.length) wet = polygonClipping.difference(wet, ...dry);
    if (wet.length) land = polygonClipping.difference(land, wet);
  }

  const made = { outlines: [] as XZ[][], holes: 0 };
  for (const poly of land) unholed(poly, made);
  return { ...made, loose };
}

/**
 * A polygon as outlines with no holes in them, which is all the engine's ground can be: land round
 * a lake is cut in two through the lake, so each half has the lake on its edge. A hole too small to
 * matter (a pond) is left as ground and counted.
 */
function unholed(poly: Poly, into: { outlines: XZ[][]; holes: number }, depth = 0): void {
  const BIG = 1e7;
  const lake = poly.slice(1).find((h) => Math.abs(area(h)) >= POND);
  if (!lake || depth > 40) {
    into.holes += poly.length - 1;
    const o = tidy(poly[0]!);
    if (o.length >= 3 && Math.abs(area(o)) >= 150) into.outlines.push(o);
    return;
  }
  const xs = lake.map((p) => p[0]);
  const cut = (Math.min(...xs) + Math.max(...xs)) / 2;
  for (const half of [[[[-BIG, -BIG], [cut, -BIG], [cut, BIG], [-BIG, BIG], [-BIG, -BIG]]], [[[cut, -BIG], [BIG, -BIG], [BIG, BIG], [cut, BIG], [cut, -BIG]]]] as Poly[])
    for (const piece of polygonClipping.intersection(poly, half)) unholed(piece, into, depth + 1);
}

/** An island's outline cut to the box (the pieces of it inside, where it runs past). */
export function clipToRect(outline: XZ[], r: Rect): XZ[][] {
  if (!pastRect(outline, r)) return [outline];
  return polygonClipping
    .intersection([closed(outline)], [rectRing(r)])
    .map((poly) => tidy(poly[0]!))
    .filter((o) => o.length >= 3 && Math.abs(area(o)) >= 150);
}

/** Land outlines less the land already taken by the areas before this one. */
export function lessTaken(outlines: XZ[][], taken: XZ[][]): XZ[][] {
  if (!taken.length || !outlines.length) return outlines;
  const theirs: Multi = taken.map((o) => [closed(o)]);
  const made = { outlines: [] as XZ[][], holes: 0 };
  // one outline at a time: taken together, two that share an edge would be joined again
  for (const o of outlines) {
    const box = { x0: Math.min(...o.map((p) => p[0])), x1: Math.max(...o.map((p) => p[0])), z0: Math.min(...o.map((p) => p[1])), z1: Math.max(...o.map((p) => p[1])) };
    const near = theirs.filter((t) => t[0]!.some((p) => within(p, box, 1)) || o.some((p) => inPoly(p, t[0]!)));
    if (!near.length) made.outlines.push(o);
    else for (const poly of polygonClipping.difference([closed(o)], ...near)) unholed(poly, made);
  }
  return made.outlines;
}

function inPoly(p: XZ, poly: XZ[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** As the build keeps a ring: open, to the centimetre, no doubled points, anticlockwise in (x, z). */
function tidy(ring: XZ[]): XZ[] {
  const pts: XZ[] = [];
  for (const [x, z] of ring) {
    const p: XZ = [+x.toFixed(2), +z.toFixed(2)];
    if (!pts.length || !same(pts.at(-1)!, p)) pts.push(p);
  }
  if (pts.length > 1 && same(pts[0]!, pts.at(-1)!)) pts.pop();
  return area(pts) < 0 ? pts.reverse() : pts;
}
