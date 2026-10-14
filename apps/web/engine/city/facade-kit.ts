import * as THREE from "three";

/**
 * The stonework and ironwork of a Gamla Stan front, in geometry: quoins up the
 * corners, a rusticated ground floor, architraves round the windows with
 * pediments over the piano nobile, keystones over the ground floor's
 * openings, pilasters between the bays of the grander houses, a balcony on
 * brackets with a wrought-iron railing, open shutters, downpipes, and the
 * S-shaped iron wall anchors that hold the floor beams to the front.
 *
 * Every house dresses its street walls (never a party wall or a courtyard) in
 * its own way, chosen by its seed, and every piece that belongs to a window
 * is laid on the window the wall shader paints (city/materials.ts,
 * WINDOW_FRAGMENT): the same bays centred on the edge, the same 4 m ground
 * floor and storeys, the same window sizes from the same hash — computed here
 * in single precision, as the GPU computes it, so the two agree.
 *
 * Nothing here is a new draw call: the pieces are merged into the city's
 * plaster, stone, metal and wood, the plaster ones carrying no window grid of
 * their own, and — being inside the house's range of plaster vertices —
 * showing whatever state is marked on the house (city/wall-shader.ts).
 */
type XZ = [number, number];

/** Where the pieces go: the city builder's per-material accumulators (city/osm-city.ts `Acc`). */
export interface FacadeSink {
  vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, mx?: number, my?: number, wall?: [number, number, number]): void;
}

export interface FacadeSinks {
  /** the house's own walls: what is picked out in plaster takes the state marked on them */
  plaster: FacadeSink;
  /** stone, iron and wood too small to throw a shadow worth drawing four times over */
  stone: FacadeSink;
  metal: FacadeSink;
  wood: FacadeSink;
  /** stone that does throw one: a balcony's slab and brackets */
  solid: FacadeSink;
}

/** A house, as its walls were built: what the kit needs to lay its pieces on the painted windows. */
export interface FacadeHouse {
  /** the outline, and what each edge (i to i+1) looks onto */
  poly: XZ[];
  faces: ("none" | "street" | "shop")[];
  /** the ground floor's floor, the wall's top (absolute heights) */
  ground: number;
  top: number;
  /** the storey height and seed the wall shader was given (`aWall`), and the bay width the edges were centred with */
  storey: number;
  seed: number;
  bay: number;
  /** the wall's plaster colour */
  tint: THREE.Color;
  /** a palace, or a house of more than 18 m to its eaves */
  grand: boolean;
}

const f = Math.fround;
/** fract(sin(n) * 43758.5453) in single precision, as the wall shader's cityHash computes it */
export function cityHash(n: number): number {
  const s = f(f(Math.sin(f(n))) * f(43758.5453));
  return f(s - Math.floor(s));
}
/** seed * k, rounded as the GPU rounds it */
const sk = (seed: number, k: number) => f(f(seed) * f(k));

/** One painted window (or door), in the edge's frame: centre height above the ground floor's floor and half-size. */
export interface PaintedWindow {
  cy: number;
  hx: number;
  hy: number;
  door: boolean;
  nobile: boolean;
  attic: boolean;
}

/**
 * The window the wall shader draws in bay `k` of storey `level` (0 the ground
 * floor), on a wall `topRel` metres tall — WINDOW_FRAGMENT's layout, line for line.
 */
export function paintedWindow(seed: number, storey: number, topRel: number, level: number, k: number): PaintedWindow {
  const levels = Math.max(1, Math.floor((topRel - 4) / storey + 0.25));
  const hw = 0.46 + cityHash(sk(seed, 3.1)) * 0.16;
  const hh = Math.min(0.78 + cityHash(sk(seed, 5.7)) * 0.2, storey * 0.31);
  const nobile = level === 1 && cityHash(sk(seed, 9.3)) > 0.45;
  const attic = level >= 1 && level >= levels && levels >= 2 && cityHash(sk(seed, 11.9)) > 0.4;
  const door = level === 0 && (((k + Math.floor(sk(seed, 7))) % 3) + 3) % 3 < 0.5;
  let hx = door ? 0.62 : level === 0 ? hw + 0.08 : hw;
  let hy = door ? 1.35 : level === 0 ? 1.15 : hh;
  if (nobile) hy = Math.min(hy * 1.18, storey * 0.36);
  if (attic) {
    hx = hw * 0.8;
    hy = Math.min(hw * 0.8, storey * 0.22);
  }
  const sill = level === 0 ? 0.7 : (storey - 2 * hy) * 0.42;
  const floor = level === 0 ? 0 : 4 + (level - 1) * storey;
  return { cy: floor + (door ? 1.35 : sill + hy), hx, hy, door, nobile, attic };
}

/** the wall shader's storey count for a wall `topRel` tall */
const levelsOf = (topRel: number, storey: number) => Math.max(1, Math.floor((topRel - 4) / storey + 0.25));

/** this kit's own choices, from the seed; kept small, so they are the same on every machine */
const pick = (seed: number, k: number) => {
  const s = Math.sin((seed % 997) * 1.731 + k * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};

const CREAM = new THREE.Color(0.93, 0.9, 0.82);
const LIMESTONE = new THREE.Color(0.94, 0.91, 0.85);
const IRON = new THREE.Color(0.09, 0.09, 0.09);
const ZINC = new THREE.Color(0.42, 0.43, 0.44);
/** shutters in the old town's paints: grey-green, pale grey, oxblood, over the wood's own grain */
const SHUTTER = [new THREE.Color(0.5, 0.66, 0.52), new THREE.Color(0.8, 0.82, 0.8), new THREE.Color(0.66, 0.25, 0.2), new THREE.Color(0.42, 0.58, 0.6)];

/** one wall edge as the kit sees it: a frame (s along, y up, o out), its bays, and what it faces */
interface Edge {
  i: number;
  ax: number;
  az: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  len: number;
  margin: number;
  /** painted bays: floor(len / bay), or 0 on an edge too short for windows */
  bays: number;
  shop: boolean;
}

const _p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _n = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _c = new THREE.Vector3();

type L3 = [number, number, number]; // s, y, o

class Dresser {
  /** a moulding's attribute: the house's storey and seed, and no window grid */
  private readonly plain: [number, number, number];

  constructor(private readonly h: FacadeHouse) {
    this.plain = [h.storey, 0, h.seed];
  }

  private at(e: Edge, [s, y, o]: L3, out: THREE.Vector3) {
    return out.set(e.ax + e.tx * s + e.nx * o, y, e.az + e.tz * s + e.nz * o);
  }

  /**
   * One flat face, 3 or 4 corners in the edge's frame, turned away from `inside`
   * (a point within the solid it bounds); uvs in metres on the plane it most faces.
   */
  face(sink: FacadeSink, e: Edge, pts: L3[], inside: L3, col: THREE.Color) {
    const P = pts.map((q, i) => this.at(e, q, _p[i]!));
    _e1.subVectors(P[1]!, P[0]!);
    _e2.subVectors(P[2]!, P[0]!);
    _n.crossVectors(_e1, _e2);
    if (_n.lengthSq() < 1e-12) return;
    _n.normalize();
    this.at(e, inside, _c).sub(P[0]!);
    const flip = _n.dot(_c) > 0;
    if (flip) _n.negate();
    const ns = Math.abs(_n.x * e.tx + _n.z * e.tz);
    const no = Math.abs(_n.x * e.nx + _n.z * e.nz);
    const ny = Math.abs(_n.y);
    const uv = (q: L3): [number, number] => (no >= ns && no >= ny ? [q[0], q[1]] : ny >= ns ? [q[0], q[2]] : [q[2], q[1]]);
    const order = pts.length === 3 ? (flip ? [0, 2, 1] : [0, 1, 2]) : flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
    for (const i of order) {
      const q = pts[i]!;
      const [u, v] = uv(q);
      sink.vert(P[i]!, _n, u, v, col, q[0] - e.margin, q[1] - this.h.ground, this.plain);
    }
  }

  /**
   * A block proud of the wall, with only the faces `mask` names (FRONT, TOP, …):
   * a piece a few centimetres proud needs no top — from the street it cannot be
   * seen, from the air it is under a pixel — and nothing needs the back but iron.
   */
  box(sink: FacadeSink, e: Edge, s0: number, s1: number, y0: number, y1: number, o0: number, o1: number, col: THREE.Color, mask = FRONT | BOTTOM | ENDS) {
    if (s1 - s0 < 1e-3 || y1 - y0 < 1e-3) return;
    const m: L3 = [(s0 + s1) / 2, (y0 + y1) / 2, (o0 + o1) / 2];
    if (mask & FRONT) this.face(sink, e, [[s0, y0, o1], [s1, y0, o1], [s1, y1, o1], [s0, y1, o1]], m, col);
    if (mask & TOP) this.face(sink, e, [[s0, y1, o0], [s1, y1, o0], [s1, y1, o1], [s0, y1, o1]], m, col);
    if (mask & BOTTOM) this.face(sink, e, [[s0, y0, o0], [s1, y0, o0], [s1, y0, o1], [s0, y0, o1]], m, col);
    if (mask & START) this.face(sink, e, [[s0, y0, o0], [s0, y1, o0], [s0, y1, o1], [s0, y0, o1]], m, col);
    if (mask & END) this.face(sink, e, [[s1, y0, o0], [s1, y1, o0], [s1, y1, o1], [s1, y0, o1]], m, col);
    if (mask & BACK) this.face(sink, e, [[s0, y0, o0], [s1, y0, o0], [s1, y1, o0], [s0, y1, o0]], m, col);
  }
}

/** a box's faces: the front (away from the wall), top, bottom, the ends at its start and end along the wall, the back */
const FRONT = 1;
const TOP = 2;
const BOTTOM = 4;
const START = 8;
const END = 16;
const BACK = 32;
const ENDS = START | END;
const SOLID = FRONT | TOP | BOTTOM | ENDS;
const ROD = FRONT | ENDS | BACK;

/** Dress a house's street walls. Deterministic by its seed; nothing on an edge that faces no street. */
export function dressFacades(out: FacadeSinks, h: FacadeHouse) {
  const { poly, ground, top, storey, seed, bay, tint } = h;
  const topRel = top - ground;
  if (poly.length < 3 || topRel < 5) return;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    area += x1 * z2 - x2 * z1;
  }
  const ccw = area > 0;
  // the shader's bay, in its own precision: the edges were centred with the builder's, the windows repeat at this
  const bayF = 2.4 + cityHash(f(seed)) * 0.4;
  const edges: (Edge | null)[] = poly.map(([x1, z1], i) => {
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.8 || h.faces[i] === "none") return null;
    const tx = (x2 - x1) / len;
    const tz = (z2 - z1) / len;
    const s = ccw ? 1 : -1;
    const bays = len >= bay ? Math.floor(len / bay) : 0;
    return { i, ax: x1, az: z1, tx, tz, nx: tz * s, nz: -tx * s, len, margin: bays ? (len - bays * bay) / 2 : 0, bays, shop: h.faces[i] === "shop" };
  });
  const street = edges.filter((e): e is Edge => !!e);
  if (!street.length) return;

  const d = new Dresser(h);
  const r = (k: number) => pick(seed, k);
  const levels = levelsOf(topRel, storey);
  const courseTop = topRel >= 8 ? 4.2 : 0.55; // the string course over the ground floor, where there is one
  const eaves = topRel - 0.5; // the cornice's foot

  // what this house has
  const pilasters = h.grand && r(1) < 0.7;
  const rusticated = topRel >= 8 && r(2) < (h.grand ? 0.55 : 0.28);
  const quoins = !pilasters && r(3) < 0.35;
  const framed = r(4) < 0.5;
  const framedAll = framed && r(5) < 0.25;
  const pediment = framed && r(6) < 0.62 ? Math.floor(r(7) * (h.grand ? 4 : 3)) : -1; // 0 triangle, 1 segment, 2 cornice, 3 alternating
  const keystones = (framed || rusticated) && r(8) < 0.7;
  const balcony = topRel >= 10 && r(9) < 0.15;
  const shutters = !pilasters && r(10) < 0.15;
  const downpipe = r(11) < 0.55;
  const anchors = !pilasters && !shutters && r(12) < 0.5;

  // dressed in stone, or in plaster picked out in a paler shade of the house's own colour
  const stoneDressed = r(13) < 0.5;
  const detail: FacadeSink = stoneDressed ? out.stone : out.plaster;
  const detailCol = stoneDressed ? LIMESTONE : tint.clone().lerp(CREAM, 0.5);
  const quoinSink = r(14) < 0.5 ? out.stone : out.plaster;
  const quoinCol = quoinSink === out.stone ? LIMESTONE : tint.clone().lerp(CREAM, 0.35);
  const rustSink = r(15) < 0.5 ? out.stone : out.plaster;
  const rustCol = rustSink === out.stone ? LIMESTONE.clone().multiplyScalar(0.92) : tint.clone().multiplyScalar(0.95).lerp(CREAM, 0.12);
  const channelCol = rustCol.clone().multiplyScalar(0.5);
  const shutterCol = SHUTTER[Math.floor(r(16) * SHUTTER.length)]!;

  /** the painted windows on an edge that fit whole under the cornice: [bay centre s, window] per level */
  const windowsOf = (e: Edge, level: number) => {
    const list: [number, PaintedWindow][] = [];
    if (!e.bays) return list;
    for (let k = 0; k < e.bays; k++) {
      const w = paintedWindow(seed, storey, topRel, level, k);
      if (w.cy + w.hy > topRel - 0.7 || (level > 0 && w.cy - w.hy < 0.6)) continue;
      list.push([e.margin + (k + 0.5) * bayF, w]);
    }
    return list;
  };
  const Y = (y: number) => ground + y;
  const hw = 0.46 + cityHash(sk(seed, 3.1)) * 0.16;

  for (const e of street) {
    const prev = edges[(e.i - 1 + poly.length) % poly.length];
    const next = edges[(e.i + 1) % poly.length];
    // how far from each end the first painted opening, with its surround, keeps clear
    const clear = e.bays ? Math.max(0, e.margin + bayF / 2 - Math.max(hw + 0.08, 0.62) - 0.14) : e.len / 2;

    // --- quoins: long and short blocks, alternating, up both ends of the front
    if (quoins) {
      const q0 = rusticated ? courseTop : 0.55;
      const long = Math.min(0.85, clear - 0.04);
      if (long >= 0.34) {
        const short = long * 0.58;
        for (const end of [0, 1] as const) {
          // a corner: the edge beyond turns by more than 20°, back behind the front
          const [px, pz] = poly[end ? (e.i + 2) % poly.length : (e.i - 1 + poly.length) % poly.length]!;
          const [cx, cz] = end ? poly[(e.i + 1) % poly.length]! : poly[e.i]!;
          const ol = Math.hypot(px - cx, pz - cz) || 1;
          const ox = (px - cx) / ol;
          const oz = (pz - cz) / ol;
          // 1 where the front runs straight on
          const straight = end ? ox * e.tx + oz * e.tz : -(ox * e.tx + oz * e.tz);
          const turned = straight < 0.94 && ox * e.nx + oz * e.nz < 0.2;
          // round the corner onto another street, or against the house next door (only now and then)
          const exposed = end ? !!next : !!prev;
          if (!turned || (!exposed && r(20 + end) < 0.7)) continue;
          const bh = 0.56;
          const mask = FRONT | BOTTOM | (end ? START : END) | (exposed ? (end ? END : START) : 0);
          let row = 0;
          for (let y = q0; y + bh <= eaves - 0.02; y += bh + 0.05, row++) {
            const l = (row + end + (exposed ? 0 : 1)) % 2 ? short : long;
            const s0 = end ? e.len - l : 0;
            d.box(quoinSink, e, s0, s0 + l, Y(y), Y(y + bh), 0, 0.045, quoinCol, mask);
          }
        }
      }
    }

    // --- rusticated ground floor: a slab of render from the plinth to the string course, round the openings,
    // channelled every half metre
    if (rusticated && !e.shop) {
      const openings = windowsOf(e, 0).map(([c, w]) => ({ s0: c - w.hx - 0.14, s1: c + w.hx + 0.14, y0: w.door ? 0 : w.cy - w.hy - 0.14, y1: w.cy + w.hy + 0.14 }));
      const lo = 0.58;
      const hi = 4.0;
      const head = openings.reduce((m, o) => Math.max(m, o.y1), lo);
      const o1 = 0.045;
      const channels = (s0: number, s1: number, y0: number, y1: number) => {
        for (let k = 1; k < 8; k++) {
          const y = lo + k * ((hi - lo) / 7);
          if (y > y0 + 0.02 && y < y1 - 0.02) d.face(rustSink, e, [[s0, Y(y - 0.018), o1 + 0.002], [s1, Y(y - 0.018), o1 + 0.002], [s1, Y(y + 0.018), o1 + 0.002], [s0, Y(y + 0.018), o1 + 0.002]], [s0, Y(y), 0], channelCol);
        }
      };
      const slab = (s0: number, s1: number, y0: number, y1: number, mask: number) => {
        if (s1 - s0 < 0.05 || y1 - y0 < 0.05) return;
        d.box(rustSink, e, s0, s1, Y(y0), Y(y1), 0, o1, rustCol, mask);
        channels(s0, s1, y0, y1);
      };
      // over the openings, the whole length
      slab(0, e.len, head, hi, FRONT | BOTTOM | ENDS);
      let s = 0;
      for (const o of openings) {
        slab(s, o.s0, lo, head, FRONT | ENDS);
        if (o.y0 > lo + 0.05) slab(o.s0, o.s1, lo, o.y0, FRONT | TOP);
        if (o.y1 < head - 0.05) slab(o.s0, o.s1, o.y1, head, FRONT | BOTTOM);
        s = o.s1;
      }
      slab(s, e.len, lo, head, FRONT | ENDS);
    }

    // --- keystones over the ground floor's openings
    if (keystones && !e.shop)
      for (const [c, w] of windowsOf(e, 0)) {
        const y0 = w.cy + w.hy - 0.08;
        const y1 = Math.min(w.cy + w.hy + 0.32, 3.9);
        const b = 0.11;
        const t = 0.17;
        const o = 0.075;
        const m: L3 = [c, Y((y0 + y1) / 2), o / 2];
        d.face(detail, e, [[c - b, Y(y0), o], [c + b, Y(y0), o], [c + t, Y(y1), o], [c - t, Y(y1), o]], m, detailCol);
        d.face(detail, e, [[c - b, Y(y0), 0], [c + b, Y(y0), 0], [c + b, Y(y0), o], [c - b, Y(y0), o]], m, detailCol);
        d.face(detail, e, [[c - b, Y(y0), 0], [c - t, Y(y1), 0], [c - t, Y(y1), o], [c - b, Y(y0), o]], m, detailCol);
        d.face(detail, e, [[c + b, Y(y0), 0], [c + t, Y(y1), 0], [c + t, Y(y1), o], [c + b, Y(y0), o]], m, detailCol);
      }

    // --- pilasters on the bay lines, from the string course to the cornice, with a base and a capital
    if (pilasters && e.bays >= 2) {
      const pw = Math.min(0.26, bayF / 2 - hw - 0.2);
      if (pw > 0.12) {
        const y0 = courseTop;
        const y1 = eaves;
        for (let k = 0; k <= e.bays; k++) {
          const c = e.margin + k * bayF;
          if (c - pw - 0.12 < 0 || c + pw + 0.12 > e.len) continue;
          d.box(detail, e, c - pw - 0.05, c + pw + 0.05, Y(y0), Y(y0 + 0.35), 0, 0.11, detailCol, FRONT | TOP | ENDS);
          d.box(detail, e, c - pw, c + pw, Y(y0 + 0.35), Y(y1 - 0.4), 0, 0.075, detailCol, FRONT | ENDS);
          d.box(detail, e, c - pw - 0.06, c + pw + 0.06, Y(y1 - 0.4), Y(y1 - 0.28), 0, 0.12, detailCol, FRONT | BOTTOM | ENDS);
          d.box(detail, e, c - pw - 0.02, c + pw + 0.02, Y(y1 - 0.28), Y(y1), 0, 0.09, detailCol, FRONT | ENDS);
        }
      }
    }

    // --- architraves on the upper windows: a raised frame on the painted surround, a sill, a pediment over the piano nobile
    if (framed)
      for (let level = 1; level <= levels; level++) {
        if (level > 1 && !framedAll) break;
        const above = level < levels ? windowsOf(e, level + 1) : [];
        for (const [c, w] of windowsOf(e, level)) {
          if (w.attic) continue;
          const x0 = w.hx + 0.01;
          const x1 = w.hx + 0.15;
          const yb = w.cy - w.hy;
          const yt = w.cy + w.hy;
          const o = 0.05;
          d.box(detail, e, c - x1, c - x0, Y(yb), Y(yt + 0.01), 0, o, detailCol, FRONT | START);
          d.box(detail, e, c + x0, c + x1, Y(yb), Y(yt + 0.01), 0, o, detailCol, FRONT | END);
          d.box(detail, e, c - x1, c + x1, Y(yt + 0.01), Y(yt + 0.19), 0, o, detailCol, FRONT | BOTTOM | ENDS);
          d.box(detail, e, c - x1 - 0.06, c + x1 + 0.06, Y(yb - 0.11), Y(yb), 0, 0.09, detailCol);
          if (level !== 1 || pediment < 0) continue;
          // the room over it: to the next window's sill, or the cornice
          const nextFoot = above.length ? above[0]![1].cy - above[0]![1].hy - 0.2 : eaves - 0.05;
          const base = yt + 0.19;
          if (nextFoot - base < 0.12) continue;
          const hx = x1 + 0.12;
          d.box(detail, e, c - hx, c + hx, Y(base), Y(base + 0.08), 0, 0.14, detailCol, SOLID);
          const room = nextFoot - base - 0.08;
          const k = Math.round((c - e.margin) / bayF - 0.5);
          const kind = pediment === 3 ? (k % 2 ? 1 : 0) : pediment;
          if (kind === 2 || room < 0.16) continue;
          const ph = Math.min(kind === 0 ? 0.42 : 0.34, room);
          const y0 = base + 0.08;
          const po = 0.12;
          const pts: [number, number][] = [];
          if (kind === 0) pts.push([-hx, 0], [0, ph], [hx, 0]);
          else
            for (let j = 0; j <= 4; j++) {
              // a segment of a circle through both ends and the crown
              const R = (hx * hx + ph * ph) / (2 * ph);
              const a0 = Math.asin(hx / R);
              const a = -a0 + (2 * a0 * j) / 4;
              pts.push([R * Math.sin(a), R * Math.cos(a) - (R - ph)]);
            }
          const m: L3 = [c, Y(y0 + ph * 0.3), po / 2];
          // the tympanum's face, as a fan from the middle of its foot, and its raking tops back to the wall
          for (let j = 0; j + 1 < pts.length; j++) {
            const [ax, ay] = pts[j]!;
            const [bx, by] = pts[j + 1]!;
            d.face(detail, e, [[c, Y(y0), po], [c + ax, Y(y0 + ay), po], [c + bx, Y(y0 + by), po]], m, detailCol);
            d.face(detail, e, [[c + ax, Y(y0 + ay), 0], [c + bx, Y(y0 + by), 0], [c + bx, Y(y0 + by), po], [c + ax, Y(y0 + ay), po]], m, detailCol);
          }
        }
      }

    // --- shutters, folded open against the wall either side of the upper windows
    if (shutters && e.bays)
      for (let level = 1; level <= levels; level++)
        for (const [c, w] of windowsOf(e, level)) {
          if (w.attic) continue;
          const x0 = w.hx + (framed ? 0.17 : 0.1);
          const lw = Math.min(w.hx, bayF / 2 - x0 - 0.04);
          if (lw < 0.26) continue;
          const yb = w.cy - w.hy - 0.02;
          const yt = w.cy + w.hy + 0.02;
          for (const side of [-1, 1]) {
            const a = c + side * x0;
            const b = c + side * (x0 + lw);
            d.box(out.wood, e, Math.min(a, b), Math.max(a, b), Y(yb), Y(yt), 0.02, 0.055, shutterCol);
          }
        }

    // --- wall anchors: iron S-irons on the floor lines, holding the beams, on the piers either side of the front
    if (anchors && e.bays >= 2)
      for (let level = topRel >= 8 ? 2 : 1; level <= levels; level++) {
        const y = 4 + (level - 1) * storey;
        if (y > eaves - 0.6) break;
        const ks = e.bays >= 3 ? [1, e.bays - 1] : [0, e.bays];
        for (const k of ks) {
          const c = e.margin + k * bayF;
          if (c < 0.3 || c > e.len - 0.3) continue;
          sIron(d, out.metal, e, c, Y(y), (level + k) % 2 === 0);
        }
      }
  }

  // --- a downpipe down one end of the best front, from a hopper under the cornice
  const main = street.reduce((p, q) => (q.len > p.len ? q : p));
  if (downpipe && main.len >= 3) {
    const end = r(30) < 0.5;
    const s = end ? main.len - 0.14 : 0.14;
    const o = 0.13;
    const rr = 0.05;
    const y0 = ground + 0.05;
    const y1 = top - 0.75;
    // the half of the pipe that faces the street
    for (let j = 0; j < 3; j++) {
      const a0 = (j / 6) * Math.PI * 2;
      const a1 = ((j + 1) / 6) * Math.PI * 2;
      const P = (a: number, y: number): L3 => [s + Math.cos(a) * rr, y, o + Math.sin(a) * rr];
      d.face(out.metal, main, [P(a0, y0), P(a1, y0), P(a1, y1), P(a0, y1)], [s, (y0 + y1) / 2, o], ZINC);
    }
    // the hopper, the collar at the foot, and a clip every couple of metres
    d.box(out.metal, main, s - 0.12, s + 0.12, y1, y1 + 0.28, 0.02, 0.26, ZINC, SOLID);
    d.box(out.metal, main, s - 0.07, s + 0.07, y0, y0 + 0.2, 0.06, 0.2, ZINC, FRONT | ENDS);
    for (let y = y0 + 1.8; y < y1 - 0.5; y += 2.2) d.box(out.metal, main, s - 0.07, s + 0.07, y, y + 0.05, 0, 0.19, IRON, FRONT);
  }

  // --- a balcony: a stone slab on two brackets under a first-floor window of the best front, railed in iron
  if (balcony && main.bays >= 3 && !main.shop) {
    const k = Math.floor(main.bays / 2);
    const c = main.margin + (k + 0.5) * bayF;
    const w = paintedWindow(seed, storey, topRel, 1, k);
    if (!w.attic && w.cy + w.hy <= topRel - 0.7) {
      const half = Math.min(w.hx + 0.5, bayF / 2 - (pilasters ? 0.3 : 0.06));
      const deep = 0.62;
      const yTop = w.cy - w.hy - 0.03;
      const yBot = yTop - 0.16;
      d.box(out.solid, main, c - half, c + half, Y(yBot), Y(yTop), 0, deep, LIMESTONE, SOLID);
      // brackets: consoles tapering from the slab back into the wall
      for (const side of [-1, 1]) {
        const bx = c + side * (half - 0.22);
        const m: L3 = [bx, Y(yBot - 0.25), 0.15];
        const b0 = bx - 0.07;
        const b1 = bx + 0.07;
        const lo = yBot - 0.5;
        d.face(out.solid, main, [[b0, Y(yBot), deep - 0.08], [b1, Y(yBot), deep - 0.08], [b1, Y(lo), 0.06], [b0, Y(lo), 0.06]], m, LIMESTONE);
        d.face(out.solid, main, [[b0, Y(yBot), 0], [b0, Y(yBot), deep - 0.08], [b0, Y(lo), 0.06], [b0, Y(lo), 0]], m, LIMESTONE);
        d.face(out.solid, main, [[b1, Y(yBot), 0], [b1, Y(yBot), deep - 0.08], [b1, Y(lo), 0.06], [b1, Y(lo), 0]], m, LIMESTONE);
        d.face(out.solid, main, [[b0, Y(lo), 0], [b1, Y(lo), 0], [b1, Y(lo), 0.06], [b0, Y(lo), 0.06]], m, LIMESTONE);
      }
      // the railing: a top rail and a foot rail round three sides, square bars between
      const i0 = 0.05;
      const s0 = c - half + i0;
      const s1 = c + half - i0;
      const oF = deep - i0;
      const yR = yTop + 0.95;
      const rail = (y: number, t: number) => {
        d.box(out.metal, main, s0 - 0.025, s1 + 0.025, Y(y), Y(y + t), oF - 0.025, oF + 0.025, IRON, SOLID | BACK);
        for (const s of [s0, s1]) d.box(out.metal, main, s - 0.025, s + 0.025, Y(y), Y(y + t), 0, oF - 0.025, IRON, SOLID);
      };
      rail(yR - 0.045, 0.045);
      rail(yTop + 0.09, 0.03);
      const bar = 0.018;
      const nF = Math.max(2, Math.round((s1 - s0) / 0.12));
      for (let j = 0; j <= nF; j++) {
        const s = s0 + ((s1 - s0) * j) / nF;
        d.box(out.metal, main, s - bar / 2, s + bar / 2, Y(yTop), Y(yR - 0.045), oF - bar / 2, oF + bar / 2, IRON, ROD);
      }
      const nS = Math.max(2, Math.round(oF / 0.12));
      for (const s of [s0, s1])
        for (let j = 1; j < nS; j++) {
          const o = (oF * j) / nS;
          d.box(out.metal, main, s - bar / 2, s + bar / 2, Y(yTop), Y(yR - 0.045), o - bar / 2, o + bar / 2, IRON, ROD);
        }
      // a scroll in the middle of the front, the smith's flourish
      sIron(d, out.metal, main, c, Y(yTop + 0.5), false, oF + 0.012, 0.3);
    }
  }
}

/**
 * An S-iron: a flat wrought bar bent into an S about 0.7 m tall, a finger
 * proud of the wall, with the boss of the tie-rod at its middle.
 */
function sIron(d: Dresser, sink: FacadeSink, e: Edge, c: number, y: number, mirror: boolean, o = 0.03, size = 0.7) {
  const n = 8;
  const w = 0.022;
  const amp = size * 0.19 * (mirror ? -1 : 1);
  const pt = (t: number): [number, number] => [c + amp * Math.sin(t * Math.PI * 2), y + (t - 0.5) * size];
  for (let j = 0; j < n; j++) {
    const [s0, y0] = pt(j / n);
    const [s1, y1] = pt((j + 1) / n);
    // the bar's face, as wide as the iron across its run
    const l = Math.hypot(s1 - s0, y1 - y0) || 1;
    const px = (-(y1 - y0) / l) * w;
    const py = ((s1 - s0) / l) * w;
    d.face(sink, e, [[s0 - px, y0 - py, o], [s1 - px, y1 - py, o], [s1 + px, y1 + py, o], [s0 + px, y0 + py, o]], [s0, y0, 0], IRON);
  }
  d.box(sink, e, c - 0.04, c + 0.04, y - 0.04, y + 0.04, 0, o + 0.03, IRON, FRONT);
}
