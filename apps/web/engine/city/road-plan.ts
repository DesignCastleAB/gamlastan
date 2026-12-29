import type { CityData } from "./osm-city";

/**
 * How the car roads are planned: what OpenStreetMap says of each — lanes and
 * their directions, one-ways, speed limits, turn lanes, kerbside parking,
 * which side has a pavement — and what stands or is painted along them.
 *
 * `world/roads.json` holds it (scripts/city/roads.ts writes it, `pnpm
 * city:roads`), beside world/gamla-stan.json and keyed by its street ids, so
 * the town itself is never rebuilt for it. `applyRoads` lays it over the
 * city's data before anything reads that: a road's width becomes that of its
 * lanes, and everything built on the width (the decks, the lamps, the
 * physics, the minimap) follows.
 *
 * Nothing here decides that a street is a road: that stays `road: true` in
 * the world file (scripts/city/osm-build.ts `carRoad`).
 */
export type XZ = [number, number];
/** a polygon: its outline, then its holes */
export type Poly = XZ[][];

export interface RoadWay {
  /** lanes in all, both directions */
  lanes?: number;
  fwd?: number;
  back?: number;
  oneway?: boolean;
  /** km/h */
  speed?: number;
  /** the lanes' arrows, left to right as driven */
  turn?: string[];
  /** a parking lane on the left / right of the way as drawn */
  parkL?: boolean;
  parkR?: boolean;
  /** no pavement on this side */
  noWalkL?: boolean;
  noWalkR?: boolean;
}

export type NodeKind = "signal" | "crossing" | "giveway" | "stop" | "bus" | "bench" | "bin" | "bikes" | "bollard";

export interface RoadNode {
  k: NodeKind;
  at: XZ;
  /** the way it is on, for what stands on a road, and how many metres along it */
  way?: number;
  s?: number;
  /** which way of travel it holds: +1 as the way is drawn, -1 against it */
  dir?: 1 | -1;
  /** a crossing: painted, and with lights */
  zebra?: boolean;
  lights?: boolean;
  name?: string;
}

export interface RoadsData {
  attribution: string;
  ways: Record<string, RoadWay>;
  /** ways that are pavements or crossings of the roads: laid as part of the pavement, not as lanes of their own */
  walks: number[];
  nodes: RoadNode[];
  /** the carriageways, joined at their junctions, over land (a bridge's deck is its own: city/terrain.ts) */
  road: Poly[];
  /** the raised pavements beside them */
  walk: Poly[];
}

/** A lane's width, metres: a city street's, and the through road's. */
export const LANE = 3.25;
export const LANE_TRUNK = 3.5;
/** the gutter between the outer lane and the kerb */
export const GUTTER = 0.3;
export const PARKING = 2.1;
/** how far the kerb stands over the road */
export const KERB = 0.12;

type Street = CityData["streets"][number];

export function laneWidth(st: { kind: string }) {
  return st.kind.startsWith("trunk") || st.kind.startsWith("motorway") ? LANE_TRUNK : LANE;
}

/** Lanes each way: what is mapped, or what the width holds. `[against the way's direction, along it]` */
export function lanesOf(st: { kind: string; width: number }, w: RoadWay | undefined): [number, number] {
  const n = w?.lanes ?? Math.max(1, Math.round(st.width / laneWidth(st) - 0.35));
  if (w?.oneway) return [0, Math.max(1, n)];
  if (w?.fwd !== undefined && w.back !== undefined) return [w.back, w.fwd];
  if (n <= 1) return [0, 1];
  return [Math.floor(n / 2), Math.ceil(n / 2)];
}

/** The carriageway's width for its lanes. A single lane both ways use is wide enough for two cars to creep past. */
export function carriageway(st: { kind: string; width: number }, w: RoadWay | undefined): number {
  if (!w || w.lanes === undefined) return st.width;
  if (w.lanes === 1 && !w.oneway) return Math.max(4.8, LANE + 2 * GUTTER);
  return +(w.lanes * laneWidth(st) + 2 * GUTTER + (w.lanes === 1 ? 0.4 : 0)).toFixed(2);
}

const done = new WeakSet<object>();

/** Lay the roads' plan over the city's data, once. Call it before anything is built from the data. */
export function applyRoads(data: CityData, roads: RoadsData): CityData {
  if (done.has(data)) return data;
  done.add(data);
  for (const st of data.streets) if (st.road) st.width = carriageway(st, roads.ways[st.id]);
  data.roads = roads;
  return data;
}

/* ---- along a way ------------------------------------------------------------ */

export interface Line {
  st: Street;
  way: RoadWay;
  /** running length at each point */
  s: number[];
  length: number;
  /** half the carriageway, without parking */
  half: number;
}

export function lineOf(st: Street, way: RoadWay | undefined): Line {
  const s = [0];
  for (let i = 1; i < st.points.length; i++) s.push(s[i - 1]! + Math.hypot(st.points[i]![0] - st.points[i - 1]![0], st.points[i]![1] - st.points[i - 1]![1]));
  return { st, way: way ?? {}, s, length: s.at(-1)!, half: st.width / 2 };
}

/** The point `s` metres along, `side` metres to the right of travel (north is -z), and the unit direction there. */
export function along(l: Line, s: number, side = 0): { x: number; z: number; ux: number; uz: number } {
  const p = l.st.points;
  const q = Math.min(Math.max(s, 0), l.length);
  let i = 1;
  while (i < p.length - 1 && l.s[i]! < q) i++;
  const [ax, az] = p[i - 1]!;
  const [bx, bz] = p[i]!;
  const len = l.s[i]! - l.s[i - 1]! || 1;
  const t = (q - l.s[i - 1]!) / len;
  // the direction eases round a bend, so an offset line bends with the road and does not break at its corners
  const dir = (k: number): XZ => {
    const a = p[Math.max(k - 1, 0)]!;
    const b = p[Math.min(k + 1, p.length - 1)]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
  };
  const d0 = dir(i - 1);
  const d1 = dir(i);
  // on a long straight only the last metres before a bend turn
  const near = Math.min(4, len / 2);
  const ux0 = (bx - ax) / len;
  const uz0 = (bz - az) / len;
  const into = Math.max(0, 1 - (t * len) / near);
  const out = Math.max(0, 1 - ((1 - t) * len) / near);
  let ux = ux0 * (1 - into - out) + d0[0] * into + d1[0] * out;
  let uz = uz0 * (1 - into - out) + d0[1] * into + d1[1] * out;
  const ul = Math.hypot(ux, uz) || 1;
  ux /= ul;
  uz /= ul;
  return { x: ax + (bx - ax) * t - uz * side, z: az + (bz - az) * t + ux * side, ux, uz };
}

/** How far along a line the point nearest (x, z) is, and how far off it. */
export function project(l: Line, x: number, z: number): { s: number; d: number; side: number } {
  let best = { s: 0, d: Infinity, side: 0 };
  const p = l.st.points;
  for (let i = 1; i < p.length; i++) {
    const [ax, az] = p[i - 1]!;
    const dx = p[i]![0] - ax;
    const dz = p[i]![1] - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.min(Math.max(((x - ax) * dx + (z - az) * dz) / l2, 0), 1);
    const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best.d) best = { s: l.s[i - 1]! + Math.sqrt(l2) * t, d, side: (-dz * (x - ax) + dx * (z - az)) / Math.sqrt(l2) };
  }
  return best;
}

/** The roads, filed by 24 m cells: which carriageway a point is on, and which is nearest. */
export class RoadIndex {
  readonly lines: Line[];
  readonly byId = new Map<number, Line>();
  private readonly cells = new Map<string, Set<Line>>();

  constructor(data: CityData) {
    this.lines = data.streets.filter((s) => s.road && s.points.length >= 2).map((s) => lineOf(s, data.roads?.ways[s.id]));
    for (const l of this.lines) {
      this.byId.set(l.st.id, l);
      for (let s = 0; s <= l.length + 6; s += 6) {
        const p = along(l, s);
        for (const dx of [-12, 0, 12])
          for (const dz of [-12, 0, 12]) {
            const k = RoadIndex.key(p.x + dx, p.z + dz);
            let set = this.cells.get(k);
            if (!set) this.cells.set(k, (set = new Set()));
            set.add(l);
          }
      }
    }
  }
  private static key(x: number, z: number) {
    return `${Math.floor(x / 24)},${Math.floor(z / 24)}`;
  }
  near(x: number, z: number): Iterable<Line> {
    return this.cells.get(RoadIndex.key(x, z)) ?? [];
  }
  /** the road whose middle is nearest (x, z), within its own width and a little */
  at(x: number, z: number, margin = 1): Line | null {
    let best: Line | null = null;
    let bd = Infinity;
    for (const l of this.near(x, z)) {
      const p = project(l, x, z);
      if (p.d <= l.half + margin && p.d < bd) {
        bd = p.d;
        best = l;
      }
    }
    return best;
  }
}

/** Does `b` carry on from `a` (they share an end, and run on within ~30°)? Then what `a` paints runs on into `b`. */
export function carriesOn(a: Line, b: Line): boolean {
  const ends = (l: Line) => {
    const p = l.st.points;
    const u = (i: number, j: number): XZ => {
      const d = Math.hypot(p[j]![0] - p[i]![0], p[j]![1] - p[i]![1]) || 1;
      return [(p[j]![0] - p[i]![0]) / d, (p[j]![1] - p[i]![1]) / d];
    };
    // each end, and the direction out of the way there
    return [
      { p: p[0]!, u: u(1, 0) },
      { p: p.at(-1)!, u: u(p.length - 2, p.length - 1) },
    ];
  };
  for (const e of ends(a)) for (const f of ends(b)) if (Math.hypot(e.p[0] - f.p[0], e.p[1] - f.p[1]) < 0.6 && e.u[0] * f.u[0] + e.u[1] * f.u[1] < -0.86) return true;
  return false;
}
