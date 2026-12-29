import * as THREE from "three";
import type { CityData } from "./osm-city";
import { ASPHALT, PAVEMENT, SurfaceMap, WATER } from "./surface-map";

/**
 * The lie of the land: Gamla Stan is a hill.
 *
 * The islands rise from their quays, a couple of metres over the water, to
 * Stortorget and Storkyrkan on the crown of Stadsholmen, some fifteen metres
 * up. The build (scripts/city/osm-build.ts, "the ground") works the height
 * field out from what is known of it and stores it in world/gamla-stan.json
 * as a grid of heights (`CityData.terrain`); this file reads it back.
 *
 * `groundAt(x, z)` is the one question everyone asks — the city's builder,
 * the lanterns and trees, the walker, the car, the people: how high is the
 * surface a foot stands on here. It is the ground, bilinear between the grid's
 * nodes, or a bridge's deck where there is one. It answers `QUAY` (the old
 * flat town's ground) until a city has been set with `setTerrain`, so nothing
 * that asks early falls through the floor.
 *
 * The ground's mesh (`drape`, `islandGround`) is cut on the same grid, so its
 * vertices sit on the nodes and it differs from the bilinear surface only by a
 * cell's twist — a centimetre or two on the steepest brinken. The walker's and
 * the car's physics are built from the very same triangles (physics/city-physics.ts).
 */
type XZ = [number, number];

/** The quay's height over the water, metres: the water's edge everywhere, and the ground before a city is set. */
export const QUAY = 2.2;

/** The grid as the build writes it: node (i, j) at (x0 + i·cell, z0 + j·cell); `cm` is base64 of little-endian Int16 centimetres, row by row (j). */
export interface TerrainGrid {
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  cm: string;
}

export function encodeGrid(h: ArrayLike<number>): string {
  const bytes = new Uint8Array(h.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < h.length; i++) view.setInt16(i * 2, Math.round(h[i]! * 100), true);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function decodeGrid(g: TerrainGrid): Float32Array {
  const bin = atob(g.cm);
  const out = new Float32Array(g.nx * g.nz);
  for (let i = 0; i < out.length; i++) {
    const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    out[i] = ((v << 16) >> 16) / 100;
  }
  return out;
}

/** Bilinear on a decoded grid, clamped at its edges (all water there: the quay's height). */
export function bilinear(g: Omit<TerrainGrid, "cm">, h: Float32Array, x: number, z: number): number {
  const fx = Math.min(Math.max((x - g.x0) / g.cell, 0), g.nx - 1.000001);
  const fz = Math.min(Math.max((z - g.z0) / g.cell, 0), g.nz - 1.000001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  const k = j * g.nx + i;
  const a = h[k]!;
  const b = h[k + 1]!;
  const c = h[k + g.nx]!;
  const d = h[k + g.nx + 1]!;
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** A bridge's deck, piece by piece: each piece a straight run with its height at either end. */
interface Deck {
  a: XZ;
  b: XZ;
  ya: number;
  yb: number;
  half: number;
}

/** One step of a flight: level from `a` to `b` along the street's line, `half` its width either side, its top at `y`. */
export interface Tread {
  a: XZ;
  b: XZ;
  y: number;
  half: number;
}

/** The tallest riser a flight is cut into, metres. */
export const RISER = 0.16;

/** A piece of a bridge's deck: from `a` at height ya to `b` at yb, and whether it lies over land (and so is the ground). */
export type DeckPiece = [a: XZ, b: XZ, ya: number, yb: number, land: boolean];

/** How far a drawn deck runs past its end points (osm-city.ts squares its ends off by this). */
export const DECK_OVERHANG = 0.3;
/** The longest straight piece a deck or a street is cut into, so it follows the ground. */
export const PIECE = 2;

export class Terrain {
  readonly grid: Omit<TerrainGrid, "cm">;
  private readonly h: Float32Array;
  private readonly decks: Deck[] = [];
  private readonly deckCells = new Map<string, number[]>();
  private readonly profiles = new Map<number, Profile>();

  constructor(readonly data: CityData) {
    const g = data.terrain;
    if (g) {
      this.grid = { x0: g.x0, z0: g.z0, cell: g.cell, nx: g.nx, nz: g.nz };
      this.h = decodeGrid(g);
    } else {
      // a city built before the ground was: flat at the quay, one cell
      this.grid = { x0: -1e4, z0: -1e4, cell: 2e4, nx: 2, nz: 2 };
      this.h = new Float32Array(4).fill(QUAY);
    }
    for (const st of data.streets) {
      if (!st.bridge || st.points.length < 2) continue;
      for (const seg of this.deckPieces(st)) for (const [a, b, ya, yb, land] of seg) if (!land) this.addDeck({ a, b, ya, yb, half: st.width / 2 });
    }
  }

  /** The bare ground, bridges or no. */
  ground(x: number, z: number): number {
    return bilinear(this.grid, this.h, x, z);
  }

  /** The highest bridge deck over (x, z), or null off every bridge. */
  deck(x: number, z: number): number | null {
    let best: number | null = null;
    for (const k of this.deckCells.get(Terrain.key(x, z)) ?? []) {
      const d = this.decks[k]!;
      const dx = d.b[0] - d.a[0];
      const dz = d.b[1] - d.a[1];
      const l2 = dx * dx + dz * dz || 1;
      const t = ((x - d.a[0]) * dx + (z - d.a[1]) * dz) / l2;
      const over = DECK_OVERHANG / Math.sqrt(l2);
      if (t < -over || t > 1 + over) continue;
      const tc = Math.min(Math.max(t, 0), 1);
      if (Math.hypot(d.a[0] + dx * tc - x, d.a[1] + dz * tc - z) > d.half) continue;
      const y = d.ya + (d.yb - d.ya) * tc;
      if (best === null || y > best) best = y;
    }
    return best;
  }

  /** What a wheel stands on: a bridge's deck where there is one, else the ground. */
  road(x: number, z: number): number {
    const g = this.ground(x, z);
    const d = this.deck(x, z);
    return d !== null && d > g ? d : g;
  }

  /** What a foot stands on: the same, or the raised pavement beside a road (city/surface-map.ts). */
  at(x: number, z: number): number {
    return this.road(x, z) + (this.surfaces.at(x, z) === PAVEMENT ? this.surfaces.rise(x, z) : 0);
  }

  /** What a tyre is on at (x, z): the surface, or asphalt on a bridge's deck. */
  underWheel(x: number, z: number): number {
    const s = this.surfaces.at(x, z);
    return s === WATER ? ASPHALT : s;
  }

  private map: SurfaceMap | null = null;
  /** what the ground is made of, and where the pavements stand up from it */
  get surfaces(): SurfaceMap {
    return (this.map ??= new SurfaceMap(this.data));
  }

  /**
   * The decks' heights, worked out once for every bridge together. Over land
   * a deck is the ground (a bridge's approach, or where it crosses an island,
   * is no step up from the street beside it); over the water it runs straight
   * from the ground at one shore to the ground at the other. Where two bridges
   * cross over the water, or one lands on another's deck, they are made to
   * meet: each such point is pinned to a height both share, and the spans
   * either side run to it.
   */
  private profilesOf(): Map<number, Profile> {
    if (this.profiles.size) return this.profiles;
    const bridges = this.data.streets.filter((s) => s.bridge && s.points.length >= 2);
    const islands = this.data.islands.map((i) => i.outline);
    const onLand = (p: XZ) => islands.some((r) => inside(p, r));
    const pins = new Map<number, [number, number][]>(bridges.map((b) => [b.id, []]));
    for (const b of bridges) {
      const S: number[] = [];
      const P: XZ[] = [];
      let s = 0;
      for (let i = 1; i < b.points.length; i++) {
        const [x1, z1] = b.points[i - 1]!;
        const [x2, z2] = b.points[i]!;
        const len = Math.hypot(x2 - x1, z2 - z1);
        const n = Math.max(1, Math.ceil(len));
        for (let k = i === 1 ? 0 : 1; k <= n; k++) {
          S.push(s + (len * k) / n);
          P.push([x1 + ((x2 - x1) * k) / n, z1 + ((z2 - z1) * k) / n]);
        }
        s += len;
      }
      this.profiles.set(b.id, { st: b, s: S, p: P, land: P.map(onLand), g: P.map(([x, z]) => this.ground(x, z)), y: [] });
    }
    const solve = () => {
      for (const b of bridges) {
        const pr = this.profiles.get(b.id)!;
        const pin = [...pins.get(b.id)!].sort((u, v) => u[0] - v[0]);
        pr.y = pr.g.slice();
        // each run over the water: straight between the heights at its ends, through its pins
        for (let k = 0; k < pr.s.length; ) {
          if (pr.land[k]) {
            k++;
            continue;
          }
          let e = k;
          while (e + 1 < pr.s.length && !pr.land[e + 1]) e++;
          const lo = k > 0 ? k - 1 : k;
          const hi = e < pr.s.length - 1 ? e + 1 : e;
          const knots: [number, number][] = [[pr.s[lo]!, pr.g[lo]!], ...pin.filter(([ps]) => ps > pr.s[lo]! + 1e-6 && ps < pr.s[hi]! - 1e-6), [pr.s[hi]!, pr.g[hi]!]];
          // a run's end that is the bridge's own end, landing on another deck: that deck's height
          for (const [ps, ph] of pin) {
            if (Math.abs(ps - pr.s[lo]!) < 1e-6) knots[0] = [ps, ph];
            if (Math.abs(ps - pr.s[hi]!) < 1e-6) knots[knots.length - 1] = [ps, ph];
          }
          for (let j = lo; j <= hi; j++) pr.y[j] = lerpKnots(knots, pr.s[j]!);
          k = e + 1;
        }
      }
    };
    solve();
    // where bridges meet over the water, pin them together, and settle
    const ends = bridges.flatMap((b) => [b.points[0]!, b.points.at(-1)!]);
    const sharedEnd = (p: XZ) => ends.filter((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) < 1.5).length > 1;
    // (where they meet does not move as they settle: found once)
    const meets: { a: Profile; sa: number; b: Profile; sb: number; end: boolean }[] = [];
    const all = [...this.profiles.values()];
    for (let i = 0; i < all.length; i++) {
      const A = all[i]!;
      for (let j = i + 1; j < all.length; j++)
        for (const [sa, sb, at] of crossings(A, all[j]!)) if (!onLand(at) && !sharedEnd(at)) meets.push({ a: A, sa, b: all[j]!, sb, end: false });
      // its ends, where they land on another's deck over the water
      for (const [end, se] of [
        [A.p[0]!, 0],
        [A.p.at(-1)!, A.s.at(-1)!],
      ] as [XZ, number][]) {
        if (onLand(end) || sharedEnd(end)) continue;
        for (const B of all) {
          if (B === A) continue;
          const on = nearest(B, end);
          if (on && on[1] <= B.st.width / 2 + 0.5) meets.push({ a: A, sa: se, b: B, sb: on[0], end: true });
        }
      }
    }
    for (let iter = 0; meets.length && iter < 4; iter++) {
      for (const b of bridges) pins.set(b.id, []);
      for (const m of meets) {
        const hb = profileAt(m.b, m.sb);
        // a crossing meets halfway; an end that lands on another's deck takes that deck's height
        const h = m.end ? hb : (profileAt(m.a, m.sa) + hb) / 2;
        pins.get(m.a.st.id)!.push([m.sa, h]);
        if (!m.end) pins.get(m.b.st.id)!.push([m.sb, h]);
      }
      solve();
    }
    return this.profiles;
  }

  /** A bridge's deck height at `s` metres along it. */
  deckHeight(st: CityData["streets"][number], s: number): number {
    const pr = this.profilesOf().get(st.id);
    if (pr) return profileAt(pr, s);
    const [x, z] = pointAt(st.points, s);
    return this.ground(x, z);
  }

  /**
   * A bridge cut into straight pieces no longer than `PIECE`, each with its
   * deck height at both ends and whether it lies over land, segment by segment
   * (index i - 1 for the segment ending at point i; none for a segment of no
   * length): what the city draws and the physics lays. A piece over land is the
   * ground itself — laid on it like a street, with no deck of its own to stand
   * proud of the ground at its edges.
   */
  deckPieces(st: CityData["streets"][number]): DeckPiece[][] {
    const out: DeckPiece[][] = [];
    const pr = this.profilesOf().get(st.id);
    /** every sample from s0 to s1 (and the one either side) over land */
    const land = (s0: number, s1: number) => {
      if (!pr) return false;
      for (let k = 0; k < pr.s.length; k++) if (pr.s[k]! > s0 - 1 && pr.s[k]! < s1 + 1 && !pr.land[k]) return false;
      return true;
    };
    let s = 0;
    for (let i = 1; i < st.points.length; i++) {
      const [x1, z1] = st.points[i - 1]!;
      const [x2, z2] = st.points[i]!;
      const len = Math.hypot(x2 - x1, z2 - z1);
      const seg: DeckPiece[] = [];
      out.push(seg);
      if (len < 0.01) continue;
      const n = Math.max(1, Math.ceil(len / PIECE));
      for (let k = 0; k < n; k++) {
        const t0 = k / n;
        const t1 = (k + 1) / n;
        const s0 = s + len * t0;
        const s1 = s + len * t1;
        seg.push([[x1 + (x2 - x1) * t0, z1 + (z2 - z1) * t0], [x1 + (x2 - x1) * t1, z1 + (z2 - z1) * t1], this.deckHeight(st, s0), this.deckHeight(st, s1), land(s0, s1)]);
      }
      s += len;
    }
    return out;
  }

  /**
   * A flight of steps (`steps: true`) as treads, segment by segment: each
   * segment that climbs more than a riser is cut into equal treads, every one
   * level at the height of the ground under its middle (a few centimetres
   * over), so the flight straddles the slope by half a riser either way and a
   * foot on the ground is on a tread. A segment too flat for steps is null (it
   * is laid as a street). The city draws them; the walker walks the slope.
   */
  stairs(st: CityData["streets"][number]): (Tread[] | null)[] {
    const out: (Tread[] | null)[] = [];
    for (let i = 1; i < st.points.length; i++) {
      const [x1, z1] = st.points[i - 1]!;
      const [x2, z2] = st.points[i]!;
      const len = Math.hypot(x2 - x1, z2 - z1);
      const y1 = this.ground(x1, z1);
      const y2 = this.ground(x2, z2);
      const n = Math.ceil(Math.abs(y2 - y1) / RISER);
      if (len < 0.5 || n < 2 || len / n < 0.22) {
        out.push(n >= 2 && len >= 0.5 ? this.steep(st, x1, z1, x2, z2, y1, y2, len) : null);
        continue;
      }
      const treads: Tread[] = [];
      for (let k = 0; k < n; k++) {
        const t0 = k / n;
        const t1 = (k + 1) / n;
        const a: XZ = [x1 + (x2 - x1) * t0, z1 + (z2 - z1) * t0];
        const b: XZ = [x1 + (x2 - x1) * t1, z1 + (z2 - z1) * t1];
        treads.push({ a, b, y: this.ground((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) + 0.04, half: st.width / 2 });
      }
      out.push(treads);
    }
    return out;
  }

  /** A flight steeper than steps of a sensible going: as many treads as fit at 0.22 m, the risers as tall as they must be. */
  private steep(st: CityData["streets"][number], x1: number, z1: number, x2: number, z2: number, y1: number, y2: number, len: number): Tread[] {
    const n = Math.max(2, Math.floor(len / 0.22));
    const treads: Tread[] = [];
    for (let k = 0; k < n; k++) {
      const a: XZ = [x1 + ((x2 - x1) * k) / n, z1 + ((z2 - z1) * k) / n];
      const b: XZ = [x1 + ((x2 - x1) * (k + 1)) / n, z1 + ((z2 - z1) * (k + 1)) / n];
      treads.push({ a, b, y: y1 + ((y2 - y1) * (k + 0.5)) / n + 0.04, half: st.width / 2 });
    }
    return treads;
  }

  private static key(x: number, z: number) {
    return `${Math.floor(x / 16)},${Math.floor(z / 16)}`;
  }

  private addDeck(d: Deck) {
    const k = this.decks.push(d) - 1;
    const r = d.half + DECK_OVERHANG + 0.5;
    const x0 = Math.floor((Math.min(d.a[0], d.b[0]) - r) / 16);
    const x1 = Math.floor((Math.max(d.a[0], d.b[0]) + r) / 16);
    const z0 = Math.floor((Math.min(d.a[1], d.b[1]) - r) / 16);
    const z1 = Math.floor((Math.max(d.a[1], d.b[1]) + r) / 16);
    for (let i = x0; i <= x1; i++)
      for (let j = z0; j <= z1; j++) {
        const key = `${i},${j}`;
        let list = this.deckCells.get(key);
        if (!list) this.deckCells.set(key, (list = []));
        list.push(k);
      }
  }

  /** A building's ground: the build's `base`, else the lowest point of the ground under its outline. */
  base(b: CityData["buildings"][number]): number {
    if (b.base !== undefined) return b.base;
    let lo = Infinity;
    for (const [x, z] of b.outline) lo = Math.min(lo, this.ground(x, z));
    return lo;
  }

  /**
   * A ring cut on the grid, for laying on the ground: its edges split where
   * they cross a grid line, then its triangles clipped cell by cell, so every
   * vertex can take the ground's height and the surface follows it. Returns
   * the split ring (for walls hung from its edge) and the triangles over
   * shared, deduplicated vertices. `holes` are cut out of it, split the same way.
   */
  drape(ring: XZ[], holes: XZ[][] = []): { ring: XZ[]; holes: XZ[][]; verts: XZ[]; tris: number[] } {
    const { x0, z0, cell } = this.grid;
    // 1. the ring, split at every grid line it crosses
    const cut = (ring: XZ[]): XZ[] => {
    const split: XZ[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      split.push(a);
      const ts: number[] = [];
      for (const [axis, o] of [
        [0, x0],
        [1, z0],
      ] as const) {
        const lo = Math.min(a[axis], b[axis]);
        const hi = Math.max(a[axis], b[axis]);
        for (let k = Math.ceil((lo - o) / cell); o + k * cell < hi; k++) {
          const t = (o + k * cell - a[axis]) / (b[axis] - a[axis]);
          if (t > 1e-6 && t < 1 - 1e-6) ts.push(t);
        }
      }
      ts.sort((p, q) => p - q);
      for (const t of ts) split.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    return split;
    };
    const split = cut(ring);
    const splitHoles = holes.map(cut);
    const all = [split, ...splitHoles].flat();
    // 2. its triangles, each clipped to the cells it covers
    const verts: XZ[] = [];
    const index = new Map<string, number>();
    const vert = (p: XZ) => {
      const key = `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
      let k = index.get(key);
      if (k === undefined) index.set(key, (k = verts.push(p) - 1));
      return k;
    };
    const tris: number[] = [];
    const flat = THREE.ShapeUtils.triangulateShape(
      split.map(([x, z]) => new THREE.Vector2(x, z)),
      splitHoles.map((h) => h.map(([x, z]) => new THREE.Vector2(x, z))),
    );
    for (const t of flat) {
      const tri: [XZ, XZ, XZ] = [all[t[0]!]!, all[t[1]!]!, all[t[2]!]!];
      const ccw = (tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) - (tri[2][0] - tri[0][0]) * (tri[1][1] - tri[0][1]) > 0;
      const i0 = Math.floor((Math.min(tri[0][0], tri[1][0], tri[2][0]) - x0) / cell);
      const i1 = Math.floor((Math.max(tri[0][0], tri[1][0], tri[2][0]) - x0) / cell);
      const j0 = Math.floor((Math.min(tri[0][1], tri[1][1], tri[2][1]) - z0) / cell);
      const j1 = Math.floor((Math.max(tri[0][1], tri[1][1], tri[2][1]) - z0) / cell);
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const poly = clip(tri, x0 + i * cell, z0 + j * cell, x0 + (i + 1) * cell, z0 + (j + 1) * cell);
          if (poly.length < 3) continue;
          const ids = poly.map(vert);
          for (let k = 1; k + 1 < ids.length; k++) {
            if (ids[0] === ids[k] || ids[k] === ids[k + 1] || ids[0] === ids[k + 1]) continue;
            // keep the triangulation's own winding: counter-clockwise in (x, z)
            if (ccw) tris.push(ids[0]!, ids[k]!, ids[k + 1]!);
            else tris.push(ids[0]!, ids[k + 1]!, ids[k]!);
          }
        }
    }
    return { ring: split, holes: splitHoles, verts, tris };
  }
}

/** A bridge sampled along its length, a metre or less apart: arc length, point, over land or not, the ground, the deck. */
interface Profile {
  st: CityData["streets"][number];
  s: number[];
  p: XZ[];
  land: boolean[];
  g: number[];
  y: number[];
}

function profileAt(pr: Profile, s: number): number {
  const S = pr.s;
  if (s <= S[0]!) return pr.y[0]!;
  if (s >= S.at(-1)!) return pr.y.at(-1)!;
  let lo = 0;
  let hi = S.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (S[m]! <= s) lo = m;
    else hi = m;
  }
  const t = (s - S[lo]!) / (S[hi]! - S[lo]! || 1);
  return pr.y[lo]! + (pr.y[hi]! - pr.y[lo]!) * t;
}

function lerpKnots(knots: [number, number][], s: number): number {
  for (let k = 1; k < knots.length; k++) {
    const [s0, h0] = knots[k - 1]!;
    const [s1, h1] = knots[k]!;
    if (s <= s1 || k === knots.length - 1) return h0 + ((h1 - h0) * Math.min(Math.max(s - s0, 0), s1 - s0)) / (s1 - s0 || 1);
  }
  return knots[0]![1];
}

function pointAt(pts: XZ[], s: number): XZ {
  for (let i = 1; i < pts.length; i++) {
    const [x1, z1] = pts[i - 1]!;
    const [x2, z2] = pts[i]!;
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (s <= len || i === pts.length - 1) {
      const t = Math.min(Math.max(s / (len || 1), 0), 1);
      return [x1 + (x2 - x1) * t, z1 + (z2 - z1) * t];
    }
    s -= len;
  }
  return pts[0]!;
}

/** Where two sampled bridges' lines cross: the arc length along each, and the point. */
function crossings(A: Profile, B: Profile): [number, number, XZ][] {
  const out: [number, number, XZ][] = [];
  for (let i = 1; i < A.p.length; i++) {
    const [ax, az] = A.p[i - 1]!;
    const [bx, bz] = A.p[i]!;
    for (let j = 1; j < B.p.length; j++) {
      const [cx, cz] = B.p[j - 1]!;
      const [dx, dz] = B.p[j]!;
      // far apart: no crossing (every sample is a metre or less from the next)
      if (Math.abs(ax - cx) > 3 || Math.abs(az - cz) > 3) continue;
      const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
      if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den;
      const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      out.push([A.s[i - 1]! + (A.s[i]! - A.s[i - 1]!) * t, B.s[j - 1]! + (B.s[j]! - B.s[j - 1]!) * u, [ax + (bx - ax) * t, az + (bz - az) * t]]);
    }
  }
  return out;
}

/** The arc length of the point on a bridge's line nearest `q`, and how far off it `q` is. */
function nearest(pr: Profile, q: XZ): [number, number] | null {
  let best: [number, number] | null = null;
  for (let i = 1; i < pr.p.length; i++) {
    const [ax, az] = pr.p[i - 1]!;
    const [bx, bz] = pr.p[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.min(Math.max(((q[0] - ax) * dx + (q[1] - az) * dz) / (dx * dx + dz * dz || 1), 0), 1);
    const d = Math.hypot(ax + dx * t - q[0], az + dz * t - q[1]);
    if (!best || d < best[1]) best = [pr.s[i - 1]! + (pr.s[i]! - pr.s[i - 1]!) * t, d];
  }
  return best;
}

/** Is (x, z) inside the ring (even–odd)? */
function inside([x, z]: XZ, ring: XZ[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

/** A convex polygon (here a triangle) clipped to the box [x0, x1] × [z0, z1] (Sutherland–Hodgman). */
function clip(poly: XZ[], x0: number, z0: number, x1: number, z1: number): XZ[] {
  let out = poly;
  const edges: [0 | 1, number, 1 | -1][] = [
    [0, x0, 1],
    [0, x1, -1],
    [1, z0, 1],
    [1, z1, -1],
  ];
  for (const [axis, v, s] of edges) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const p = inp[i]!;
      const q = inp[(i + 1) % inp.length]!;
      const pin = (p[axis] - v) * s >= 0;
      const qin = (q[axis] - v) * s >= 0;
      if (pin) out.push(p);
      if (pin !== qin) {
        const t = (v - p[axis]) / (q[axis] - p[axis]);
        const r: XZ = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        r[axis] = v;
        out.push(r);
      }
    }
    if (out.length < 3) return [];
  }
  return out;
}

/* ---- the one the town shares ------------------------------------------------ */

let current: Terrain | null = null;

/** Make `data`'s ground the one `groundAt` answers from (the city calls it; it is idempotent). */
export function setTerrain(data: CityData): Terrain {
  if (current?.data !== data) current = new Terrain(data);
  return current;
}

/** The terrain `groundAt` reads, if a city has been set. */
export function terrain(): Terrain | null {
  return current;
}

/**
 * How high the surface underfoot is at (x, z), metres: the ground, or a
 * bridge's deck over it. Anything that stands on the town — a tree, a lamp, a
 * person, a car set down — asks this.
 */
export function groundAt(x: number, z: number): number {
  return current ? current.at(x, z) : QUAY;
}
