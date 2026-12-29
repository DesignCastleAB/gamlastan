import type { CityData } from "./osm-city";
import { PARKING, RoadIndex, along, carriesOn, laneWidth, lanesOf, project, type Line, type RoadNode, type XZ } from "./road-plan";
import { ASPHALT, PAVEMENT, STONE, type SurfaceMap } from "./surface-map";

/**
 * What is painted on the roads and what stands beside them, worked out from
 * their plan (city/road-plan.ts), the way a Swedish street is laid out:
 *
 * - lane lines 3 m on and 9 m off, solid on the last metres before a stop
 *   line; the line between two directions likewise, and long-dashed (9 on,
 *   3 off) as it nears a junction; edge lines only on the through road;
 * - at signals a stop line, at give-ways a row of triangles;
 * - zebras: half-metre bars, half a metre apart, three metres deep, the whole
 *   road wide;
 * - arrows in lanes OpenStreetMap maps as turn lanes;
 * - parking lanes marked off from the driving lane, cut into six-metre bays;
 * - no line runs through a junction or across a zebra.
 *
 * Pure: points in, shapes out (tested in scripts/city/roads.test.ts). All of
 * it is flat; whoever draws it lays it on the road's height.
 */
export interface Stroke {
  /** the painted ribbon's middle, and its width */
  pts: XZ[];
  width: number;
}
export type Pole =
  | { k: "signal"; at: XZ; heading: number; phase: number }
  | { k: "sign"; at: XZ; heading: number; face: SignFace };
export type SignFace = "30" | "40" | "50" | "60" | "70" | "crossing" | "giveway" | "stop" | "bus";
export interface Bay {
  at: XZ;
  heading: number;
}
export interface Marks {
  strokes: Stroke[];
  /** filled shapes: arrows, give-way triangles */
  shapes: XZ[][];
  /** the wheels' paths, where the asphalt is polished dark */
  tracks: Stroke[];
  poles: Pole[];
  bays: Bay[];
  drains: XZ[];
  manholes: XZ[];
}

const hash = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};
/** the driver's heading, as the engine counts it: 0 faces +z, turning towards +x */
const headingOf = (ux: number, uz: number) => Math.atan2(ux, uz);

export function planMarks(data: CityData, map: SurfaceMap): Marks {
  const out: Marks = { strokes: [], shapes: [], tracks: [], poles: [], bays: [], drains: [], manholes: [] };
  const index = new RoadIndex(data);
  const nodes = data.roads?.nodes ?? [];
  const mates = new Map<Line, Line[]>();
  for (const l of index.lines) {
    const ends = [l.st.points[0]!, l.st.points.at(-1)!];
    const set = new Set<Line>();
    for (const e of ends) for (const b of index.near(e[0], e[1])) if (b !== l && carriesOn(l, b)) set.add(b);
    mates.set(l, [...set]);
  }
  /** how far the dashes have already run when a way takes over from the one before it */
  const phase = new Map<Line, number>();
  const phaseOf = (l: Line, seen = new Set<Line>()): number => {
    const known = phase.get(l);
    if (known !== undefined) return known;
    seen.add(l);
    const p0 = l.st.points[0]!;
    const before = mates.get(l)!.find((b) => !seen.has(b) && Math.hypot(b.st.points.at(-1)![0] - p0[0], b.st.points.at(-1)![1] - p0[1]) < 0.6);
    const v = before ? (phaseOf(before, seen) + before.length) % 12 : 0;
    phase.set(l, v);
    return v;
  };

  const crossings = nodes.filter((n) => n.k === "crossing" && n.zebra && index.byId.has(n.way ?? -1)).map((n) => ({ n, l: index.byId.get(n.way!)!, p: along(index.byId.get(n.way!)!, n.s!) }));
  const onCrossing = (x: number, z: number, pad: number) =>
    crossings.some(({ n, l, p }) => {
      const dx = x - n.at[0];
      const dz = z - n.at[1];
      return Math.abs(dx * p.ux + dz * p.uz) < 1.5 + pad && Math.abs(-p.uz * dx + p.ux * dz) < l.half + 0.5;
    });
  /** in another road's way: a junction, where nothing is painted */
  const crossed = (l: Line, x: number, z: number) => {
    for (const b of index.near(x, z)) {
      if (b === l || mates.get(l)!.includes(b)) continue;
      if (project(b, x, z).d < b.half - 0.25) return true;
    }
    return false;
  };
  const clear = (l: Line, x: number, z: number, pad = 0.7) => !crossed(l, x, z) && !onCrossing(x, z, pad);

  /* stop lines: where traffic is held, and which way it is going */
  const holds: { l: Line; s: number; dir: 1 | -1; n: RoadNode }[] = [];
  for (const n of nodes) {
    const l = index.byId.get(n.way ?? -1);
    if (!l || n.s === undefined) continue;
    const lights = n.k === "signal" || (n.k === "crossing" && n.lights && !nodes.some((m) => m.k === "signal" && Math.hypot(m.at[0] - n.at[0], m.at[1] - n.at[1]) < 16));
    if (!lights && n.k !== "giveway" && n.k !== "stop") continue;
    for (const dir of n.dir ? [n.dir] : l.way.oneway ? [1 as const] : [1 as const, -1 as const]) {
      let s = n.s;
      // short of the zebra it guards, by two metres
      const z = crossings.filter((c) => c.l === l && (c.n.s! - s) * dir > -4 && (c.n.s! - s) * dir < 7).sort((a, b) => (a.n.s! - b.n.s!) * dir)[0];
      if (z) s = z.n.s! - dir * 3.5;
      if (s < 0.3 || s > l.length - 0.3) s = Math.min(Math.max(s, 0.3), l.length - 0.3);
      if (!holds.some((h) => h.dir === dir && Math.hypot(along(h.l, h.s).x - along(l, s).x, along(h.l, h.s).z - along(l, s).z) < 5)) holds.push({ l, s, dir, n });
    }
  }
  /** metres to the next hold ahead on this way or the one it runs into, for traffic going `dir` */
  const toHold = (l: Line, s: number, dir: 1 | -1): number => {
    let best = Infinity;
    for (const h of holds) {
      if (h.dir !== dir) continue;
      if (h.l === l) {
        const d = (h.s - s) * dir;
        if (d > -0.5) best = Math.min(best, d);
      } else if (mates.get(l)!.includes(h.l)) {
        const e = dir === 1 ? l.st.points.at(-1)! : l.st.points[0]!;
        const p = project(h.l, e[0], e[1]);
        const d = (h.s - p.s) * dir;
        if (p.d < 0.6 && d >= 0) best = Math.min(best, d + (dir === 1 ? l.length - s : s));
      }
    }
    return best;
  };

  /** walk a line at `side`, painting where `on` says and the way is clear, as unbroken strokes */
  const paint = (into: Stroke[], l: Line, side: (s: number) => number, width: number, on: (s: number) => boolean, pad = 0.7, step = 0.5) => {
    let run: XZ[] = [];
    const flush = () => {
      if (run.length >= 2) into.push({ pts: run, width });
      run = [];
    };
    const n = Math.max(1, Math.round(l.length / step));
    for (let k = 0; k <= n; k++) {
      const s = (l.length * k) / n;
      const p = along(l, s, side(s));
      if (on(s) && clear(l, p.x, p.z, pad)) run.push([p.x, p.z]);
      else flush();
    }
    flush();
  };

  for (const l of index.lines) {
    const w = l.way;
    const lw = laneWidth(l.st);
    const [back, fwd] = lanesOf(l.st, w);
    const total = back + fwd;
    // the lanes fill the road between its gutters
    const lane = Math.min(lw, (l.half * 2 - 0.4) / total);
    const left = -(total * lane) / 2;
    const ph = phaseOf(l);
    const dashed = (s: number, onM: number) => (s + ph) % 12 < onM;
    for (let i = 1; i < total; i++) {
      const side = left + i * lane;
      const divide = i === back;
      paint(out.strokes, l, () => side, divide ? 0.15 : 0.12, (s) => {
        const near = Math.min(i >= back ? toHold(l, s, 1) : Infinity, i <= back && back ? toHold(l, s, -1) : Infinity);
        if (near < 20) return true;
        return dashed(s, divide && near < 50 ? 9 : 3);
      });
    }
    if (l.st.kind.startsWith("trunk")) for (const side of [-l.half + 0.3, l.half - 0.3]) paint(out.strokes, l, () => side, 0.15, () => true);
    // the wheels run a metre and a half apart in every lane
    for (let i = 0; i < total; i++) for (const o of [-0.78, 0.78]) paint(out.tracks, l, () => left + (i + 0.5) * lane + o, 0.62, () => true, -9, 1.5);

    // arrows, in lanes said to turn: twice, on the way up to the end of the way
    if (w.turn && l.length > 9 && w.turn.length === fwd)
      w.turn.forEach((t, i) => {
        const to = t.split(";").filter((x) => /left|right|through/.test(x));
        if (!to.length) return;
        for (const back of [7, 27]) {
          const s = l.length - back;
          if (s < 3) continue;
          const c = along(l, s, left + (l.way.oneway ? i + 0.5 : total - fwd + i + 0.5) * lane);
          if (!clear(l, c.x, c.z, 3)) continue;
          for (const shape of arrow(to)) out.shapes.push(shape.map(([f, r]) => [c.x + c.ux * f - c.uz * r, c.z + c.uz * f + c.ux * r] as XZ));
        }
      });

    // parking: a thin line along the lane, a tick between the bays, and the bays themselves
    for (const [on, sg] of [[w.parkL, -1], [w.parkR, 1]] as const) {
      if (!on) continue;
      const edge = l.half * sg;
      const here = (s: number, o: number) => {
        const p = along(l, s, edge + sg * o);
        return map.at(p.x, p.z) === ASPHALT;
      };
      paint(out.strokes, l, () => edge, 0.1, (s) => here(s, 1), 9);
      const bays = Math.floor((l.length - 2) / 6);
      const first = (l.length - bays * 6) / 2;
      for (let b = 0; b <= bays; b++) {
        const s = first + b * 6;
        const p = along(l, s, edge);
        const q = along(l, s, edge + sg * (PARKING - 0.1));
        // nobody parks within ten metres of a crossing, or on one
        if (here(s, 1) && clear(l, p.x, p.z, 8.5)) out.strokes.push({ pts: [[p.x, p.z], [q.x, q.z]], width: 0.1 });
        if (b === bays) continue;
        const m = along(l, s + 3, edge + sg * 1.05);
        if (here(s + 0.8, 0.6) && here(s + 5.2, 0.6) && here(s + 3, 1.7) && clear(l, m.x, m.z, 8.5)) {
          // parked the way the traffic beside it goes
          const dir = w.oneway || sg === 1 ? 1 : -1;
          out.bays.push({ at: [m.x, m.z], heading: headingOf(m.ux * dir, m.uz * dir) });
        }
      }
    }

    // gullies at the kerb on the outer side, and now and then a manhole in a lane
    for (let s = 6 + hash(l.st.id) * 8; s < l.length - 2; s += 22) {
      const p = along(l, s, l.half - 0.28);
      if (!l.st.bridge && !w.parkR && clear(l, p.x, p.z, 1)) out.drains.push([p.x, p.z]);
    }
    for (let s = 9 + hash(l.st.id + 1) * 22; s < l.length - 3; s += 34) {
      const p = along(l, s, left + (Math.floor(hash(s + l.st.id) * total) + 0.5) * lane + (hash(s) - 0.5) * 0.5);
      if (!l.st.bridge && !onCrossing(p.x, p.z, 1)) out.manholes.push([p.x, p.z]);
    }
  }

  /* zebras: bars along the road, spread over the whole of it */
  for (const { l, p, n } of crossings) {
    // the road's true width here, parking and tapers included
    const reach = (sg: number) => {
      let r = l.half - 0.1;
      if (l.st.bridge) return r;
      while (r < l.half + 6) {
        const x = n.at[0] - p.uz * sg * (r + 0.2);
        const z = n.at[1] + p.ux * sg * (r + 0.2);
        if (map.at(x, z) !== ASPHALT || [...index.near(x, z)].some((b) => b !== l && !mates.get(l)!.includes(b) && project(b, x, z).d < b.half)) break;
        r += 0.2;
      }
      return r;
    };
    const a = -reach(-1);
    const b = reach(1);
    const bars = Math.max(2, Math.floor((b - a) / 1));
    for (let k = 0; k < bars; k++) {
      const o = a + (b - a) * ((k + 0.5) / bars);
      const x = n.at[0] - p.uz * o;
      const z = n.at[1] + p.ux * o;
      out.strokes.push({ pts: [[x - p.ux * 1.5, z - p.uz * 1.5], [x, z], [x + p.ux * 1.5, z + p.uz * 1.5]], width: 0.5 });
    }
  }

  /* what holds the traffic: the line on the road, the post beside it */
  const groups: { at: XZ; heading: number }[] = [];
  const phaseFor = (at: XZ, heading: number) => {
    let g = groups.find((q) => Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) < 55);
    if (!g) groups.push((g = { at, heading }));
    const d = Math.abs(Math.atan2(Math.sin(2 * (heading - g.heading)), Math.cos(2 * (heading - g.heading)))) / 2;
    return d < Math.PI / 4 ? 0 : 0.5;
  };
  /** beside the road at `s`, on the driver's right if a post can stand there, else the left */
  const beside = (l: Line, s: number, dir: 1 | -1): XZ | null => {
    for (const sg of [dir, -dir])
      for (const o of [0.55, 0.9, 2.6]) {
        const p = along(l, s, sg * (l.half + o));
        const m = map.at(p.x, p.z);
        if ((m === PAVEMENT || m === STONE) && !(index.at(p.x, p.z, 0.2) ?? null)) return [p.x, p.z];
      }
    if (l.st.bridge) {
      const p = along(l, s, dir * (l.half - 0.35));
      return [p.x, p.z];
    }
    return null;
  };
  for (const h of holds) {
    const { l, s, dir, n } = h;
    const [back, fwd] = lanesOf(l.st, l.way);
    const from = l.way.oneway ? -l.half + 0.3 : dir === 1 ? (l.half * 2 * back) / (back + fwd) - l.half + 0.1 : -l.half + 0.3;
    const to = l.way.oneway ? l.half - 0.3 : dir === 1 ? l.half - 0.3 : (l.half * 2 * back) / (back + fwd) - l.half - 0.1;
    const A = along(l, s, from);
    const B = along(l, s, to);
    const heading = headingOf(A.ux * dir, A.uz * dir);
    if (n.k === "giveway") {
      const count = Math.max(2, Math.floor((to - from) / 0.75));
      for (let k = 0; k < count; k++) {
        const o = from + ((k + 0.5) / count) * (to - from);
        const p = along(l, s, o);
        // the point towards the driver who must wait
        out.shapes.push([[p.x - p.uz * 0.25, p.z + p.ux * 0.25], [p.x + p.uz * 0.25, p.z - p.ux * 0.25], [p.x - p.ux * 0.7 * dir, p.z - p.uz * 0.7 * dir]]);
      }
    } else out.strokes.push({ pts: [[A.x, A.z], [B.x, B.z]], width: 0.3 });
    const at = beside(l, s, dir);
    if (!at) continue;
    if (n.k === "giveway" || n.k === "stop") out.poles.push({ k: "sign", at, heading, face: n.k === "stop" ? "stop" : "giveway" });
    else out.poles.push({ k: "signal", at, heading, phase: phaseFor(at, heading) });
  }

  /* signs: a crossing with no lights, a new limit, a bus stop */
  for (const { n, l } of crossings) {
    if (n.lights) continue;
    for (const dir of l.way.oneway ? [1 as const] : [1 as const, -1 as const]) {
      const at = beside(l, n.s! - dir * 2, dir);
      const p = along(l, n.s!);
      if (at && !out.poles.some((q) => Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) < 2)) out.poles.push({ k: "sign", at, heading: headingOf(p.ux * dir, p.uz * dir), face: "crossing" });
    }
  }
  for (const l of index.lines) {
    const v = l.way.speed;
    if (!v || l.length < 12 || ![30, 40, 50, 60, 70].includes(v)) continue;
    const p0 = l.st.points[0]!;
    const before = mates.get(l)!.find((b) => Math.hypot(b.st.points.at(-1)![0] - p0[0], b.st.points.at(-1)![1] - p0[1]) < 0.6);
    if (before && before.way.speed === v) continue;
    const at = beside(l, 5, 1);
    const p = along(l, 5);
    if (at && !out.poles.some((q) => Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) < 4)) out.poles.push({ k: "sign", at, heading: headingOf(p.ux, p.uz), face: String(v) as SignFace });
  }
  for (const n of nodes) {
    if (n.k !== "bus") continue;
    let best: { l: Line; d: number; s: number } | null = null;
    for (const l of index.near(...n.at)) {
      const p = project(l, ...n.at);
      if (p.d < (best?.d ?? 12)) best = { l, d: p.d, s: p.s };
    }
    if (!best) continue;
    const p = along(best.l, best.s);
    out.poles.push({ k: "sign", at: n.at, heading: headingOf(p.ux, p.uz), face: "bus" });
  }
  return out;
}

/** An arrow in the lane's own frame (metres ahead, metres to the right), as convex pieces. */
function arrow(to: string[]): XZ[][] {
  const out: XZ[][] = [];
  const quad = (a: XZ, b: XZ, w: number) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const n: XZ = [(-(b[1] - a[1]) / l) * w, ((b[0] - a[0]) / l) * w];
    out.push([[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]], [b[0] - n[0], b[1] - n[1]], [a[0] - n[0], a[1] - n[1]]]);
  };
  const through = to.some((t) => t.includes("through"));
  quad([-2.4, 0], [through ? 1.3 : 0.2, 0], 0.075);
  if (through) out.push([[2.6, 0], [1.2, 0.3], [1.2, -0.3]]);
  for (const [name, r] of [["left", -1], ["right", 1]] as const) {
    if (!to.some((t) => t.includes(name))) continue;
    quad([0.1, 0], [0.75, 0.45 * r], 0.09);
    out.push([[0.95, 1.05 * r], [1.25, 0.35 * r], [0.3, 0.5 * r]]);
  }
  return out;
}
