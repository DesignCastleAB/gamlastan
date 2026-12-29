/**
 * `pnpm city:roads` — how the car roads are planned, from OpenStreetMap, into world/roads.json.
 *
 * world/gamla-stan.json says where the streets run and which are car roads. This says how those
 * roads are designed: their lanes, one-ways, limits, turn lanes and kerbside parking, the signals,
 * crossings, give-ways and stops on them (assets-src/osm/<id>.roads.json, `pnpm city:fetch --roads`)
 * — and works out the surfaces that follow: the carriageways joined into one at their junctions with
 * rounded kerbs, and the raised pavements beside them, where OpenStreetMap has one, clear of houses,
 * lanes and water. engine/city/road-plan.ts lays it over the city; engine/city/roads.ts draws it.
 *
 * It never writes world/gamla-stan.json and never makes a road of a street that is not one. An area
 * whose road data is not here keeps what world/roads.json already says of its ways.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import ClipperLib from "clipper-lib";
import type { CityData } from "../../engine/city/osm-city";
import { PARKING, RoadIndex, along, applyRoads, carriageway, carriesOn, project, type NodeKind, type Poly, type RoadNode, type RoadWay, type RoadsData, type XZ } from "../../engine/city/road-plan";
import { setTerrain } from "../../engine/city/terrain";

const web = resolve(__dirname, "../..");
const cfg = JSON.parse(readFileSync(resolve(web, "world/areas.json"), "utf8")) as { origin: { lat: number; lon: number }; areas: { id: string }[] };
const data = JSON.parse(readFileSync(resolve(web, "world/gamla-stan.json"), "utf8")) as CityData;
const OUT = resolve(web, "world/roads.json");
const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as RoadsData) : null;

const M_LAT = 110_574;
const M_LON = 111_320 * Math.cos((cfg.origin.lat * Math.PI) / 180);
const toXZ = (lat: number, lon: number): XZ => [+((lon - cfg.origin.lon) * M_LON).toFixed(2), +(-(lat - cfg.origin.lat) * M_LAT).toFixed(2)];

/* ---- the tags --------------------------------------------------------------- */

type Tags = Record<string, string>;
const tagsOf = new Map<number, Tags>();
const rawNodes: { id: number; at: XZ; t: Tags }[] = [];
let have = 0;
for (const a of cfg.areas) {
  const f = resolve(web, `assets-src/osm/${a.id}.roads.json`);
  if (!existsSync(f)) {
    console.log(`[roads] ${a.id}: no road data here (pnpm city:fetch ${a.id} --roads): its ways stay as world/roads.json has them`);
    continue;
  }
  have++;
  for (const e of (JSON.parse(readFileSync(f, "utf8")) as { elements: { type: string; id: number; lat?: number; lon?: number; tags?: Tags }[] }).elements) {
    if (e.type === "way") tagsOf.set(e.id, e.tags ?? {});
    else if (e.lat !== undefined && !rawNodes.some((n) => n.id === e.id)) rawNodes.push({ id: e.id, at: toXZ(e.lat, e.lon!), t: e.tags ?? {} });
  }
}
if (!have && !prev) throw new Error("no road data at all: run `pnpm city:fetch --roads` first");

const int = (s: string | undefined) => (s && /^\d+$/.test(s) ? +s : undefined);
/** one kerb's parking: a lane of it in the street, not a bay beside it */
const parks = (t: Tags, side: "left" | "right") => {
  const v = t[`parking:${side}`] ?? t["parking:both"];
  return v === "lane";
};
const noWalk = (t: Tags, side: "left" | "right") => {
  const v = t[`sidewalk:${side}`] ?? t["sidewalk:both"];
  if (v) return v === "no";
  if (!t.sidewalk) return false;
  return t.sidewalk === "no" || t.sidewalk === "none" || (/^(left|right)$/.test(t.sidewalk) && t.sidewalk !== side);
};

const ways: Record<string, RoadWay> = {};
const walks: number[] = [];
for (const st of data.streets) {
  const t = tagsOf.get(st.id);
  if (!t) {
    if (prev?.ways[st.id]) ways[st.id] = prev.ways[st.id]!;
    if (prev?.walks.includes(st.id)) walks.push(st.id);
    continue;
  }
  if (t.footway === "sidewalk" || t.footway === "crossing" || t.cycleway === "crossing") walks.push(st.id);
  if (!st.road) continue;
  const w: RoadWay = {};
  const lanes = int(t.lanes);
  if (lanes) w.lanes = lanes;
  if (int(t["lanes:forward"]) !== undefined && int(t["lanes:backward"]) !== undefined) {
    w.fwd = int(t["lanes:forward"]);
    w.back = int(t["lanes:backward"]);
  }
  if (t.oneway === "yes" || t.junction === "roundabout") w.oneway = true;
  if (int(t.maxspeed)) w.speed = int(t.maxspeed);
  const turn = t["turn:lanes"] ?? t["turn:lanes:forward"];
  if (turn) w.turn = turn.split("|");
  if (parks(t, "left")) w.parkL = true;
  if (parks(t, "right")) w.parkR = true;
  if (st.kind.startsWith("trunk") || noWalk(t, "left")) w.noWalkL = true;
  if (st.kind.startsWith("trunk") || noWalk(t, "right")) w.noWalkR = true;
  ways[st.id] = w;
}

/* ---- the surfaces ------------------------------------------------------------- */

const roads: RoadsData = { attribution: "Data © OpenStreetMap contributors, ODbL 1.0", ways, walks, nodes: [], road: [], walk: [] };
const { Clipper, ClipperOffset, JoinType, EndType, ClipType, PolyType, PolyFillType, PolyTree } = ClipperLib;
type Path = { X: number; Y: number }[];
const K = 1000;
const P = (r: XZ[]): Path => r.map(([x, z]) => ({ X: Math.round(x * K), Y: Math.round(z * K) }));
/** closed areas, their holes wound the other way */
type Region = Path[];
const op = (type: number, a: Region, b: Region): Region => {
  const c = new Clipper();
  c.AddPaths(a, PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b, PolyType.ptClip, true);
  const out: Region = [];
  c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
};
const union = (a: Region) => op(ClipType.ctUnion, a, []);
const minus = (a: Region, b: Region) => (b.length ? op(ClipType.ctDifference, a, b) : a);
const meet = (a: Region, b: Region) => op(ClipType.ctIntersection, a, b);
const orient = (r: Path) => (Clipper.Orientation(r) ? r : [...r].reverse());
const grow = (a: Region, d: number): Region => {
  const c = new ClipperOffset(2, 0.02 * K);
  c.AddPaths(a, JoinType.jtRound, EndType.etClosedPolygon);
  const out: Region = [];
  c.Execute(out, d * K);
  return out;
};
const ribbon = (pts: XZ[], half: number, round = true): Region => {
  if (pts.length < 2) return [];
  const c = new ClipperOffset(2, 0.02 * K);
  c.AddPath(P(pts), JoinType.jtRound, round ? EndType.etOpenRound : EndType.etOpenButt);
  const out: Region = [];
  c.Execute(out, half * K);
  return out;
};
const shifted = (pts: XZ[], side: number): XZ[] =>
  pts.map(([x, z], i) => {
    const a = pts[Math.max(i - 1, 0)]!;
    const b = pts[Math.min(i + 1, pts.length - 1)]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [x - ((b[1] - a[1]) / l) * side, z + ((b[0] - a[0]) / l) * side];
  });
const disc = ([x, z]: XZ, r: number): Path => orient(P(Array.from({ length: 24 }, (_, i) => [x + Math.cos((i / 12) * Math.PI) * r, z + Math.sin((i / 12) * Math.PI) * r] as XZ)));

const inside = (region: Region, [x, z]: XZ) => {
  let hit = 0;
  for (const r of region) if (Clipper.PointInPolygon({ X: x * K, Y: z * K }, r)) hit += Clipper.Orientation(r) ? 1 : -1;
  return hit > 0;
};

const terrain = setTerrain(applyRoads(data, roads));
const index = new RoadIndex(data);
const land = union(data.islands.map((i) => orient(P(i.outline))));

/** a way's stretches over land: all of it, or a bridge's approaches */
const onLand = (st: CityData["streets"][number]): XZ[][] => {
  if (!st.bridge) return [st.points];
  const runs: XZ[][] = [];
  let run: XZ[] | null = null;
  for (const seg of terrain.deckPieces(st))
    for (const [a, b, , , over] of seg) {
      if (!over) {
        run = null;
        continue;
      }
      if (!run) runs.push((run = [a]));
      run.push(b);
    }
  return runs;
};

const withParking: Region = [];
const kerbL: Region = [];
for (const l of index.lines) {
  const w = l.way;
  for (const run of onLand(l.st)) {
    withParking.push(...ribbon(run, l.half, false));
    for (const [on, side] of [[w.parkL, -1], [w.parkR, 1]] as const) if (on) withParking.push(...ribbon(shifted(run, side * (l.half + PARKING / 2 - 0.1)), PARKING / 2 + 0.1, false));
    // the pavement's reach on each side: two metres where there is one, a kerb's width where there is not
    for (const [none, side, park] of [[w.noWalkL, -1, w.parkL], [w.noWalkR, 1, w.parkR]] as const) {
      const wide = none ? 0.45 : 2.2;
      const from = l.half + (park ? PARKING : 0) - 0.3;
      kerbL.push(...ribbon(shifted(run, side * (from + (wide + 0.3) / 2)), (wide + 0.3) / 2, false));
    }
  }
}
// where a road carries on with another number of lanes, the kerb eases from one width to the other over some
// metres, as a road loses a lane; where it carries on as it was, a disc closes the joint on a bend
const TAPER = 14;
for (const a of index.lines)
  for (const end of [0, 1]) {
    const p = end ? a.st.points.at(-1)! : a.st.points[0]!;
    if (!inside(land, p)) continue;
    for (const b of index.near(p[0], p[1])) {
      if (b === a || !carriesOn(a, b)) continue;
      const at = project(b, p[0], p[1]);
      if (at.d > 0.6) continue;
      withParking.push(disc(p, Math.min(a.half, b.half)));
      if (a.half < b.half + 0.3) continue;
      const on = at.s < b.length / 2 ? 1 : -1;
      const reach = Math.min(TAPER, b.length);
      const L: XZ[] = [];
      const R: XZ[] = [];
      for (let k = 0; k <= 7; k++) {
        const u = k / 7;
        const h = a.half + (b.half - a.half) * u * u * (3 - 2 * u);
        const l = along(b, at.s + on * reach * u, -h);
        const r = along(b, at.s + on * reach * u, h);
        L.push([l.x, l.z]);
        R.push([r.x, r.z]);
      }
      withParking.push(orient(P([...L, ...R.reverse()])));
    }
  }
// junctions: where ways meet that do not simply carry on from one another. Their corners get a kerb radius
const RADIUS = 5;
const corners: XZ[] = [];
for (const a of index.lines)
  for (const p of [a.st.points[0]!, a.st.points.at(-1)!]) {
    const others = [...index.near(p[0], p[1])].filter((b) => b !== a && project(b, p[0], p[1]).d < 0.6);
    if (others.some((b) => !carriesOn(a, b)) || others.length > 1) corners.push(p);
  }
const zones = union(corners.map((c) => disc(c, 16)));
let road = union(withParking);
road = union([...road, ...meet(grow(grow(road, RADIUS), -RADIUS), zones)]);
road = grow(grow(road, -0.4), 0.4); // no slivers
road = meet(road, land);

// what the pavement keeps off: houses, the lanes that open onto the road, steps, lawns
const houses: Region = data.buildings.filter((b) => b.minHeight < 0.5).map((b) => orient(P(b.outline)));
const openings: Region = [];
const isWalk = new Set(walks);
for (const st of data.streets) {
  if (st.road || st.bridge || isWalk.has(st.id)) continue;
  if (st.steps || /^(service|residential|unclassified|living_street|pedestrian|road)$/.test(st.kind)) openings.push(...ribbon(st.points, st.width / 2));
}
const lawns: Region = (data.greens ?? []).map((g) => orient(P(g.outline)));
// the pavements mapped as ways of their own, as wide as a pavement is
const mapped: Region = [];
for (const st of data.streets) {
  if (!isWalk.has(st.id) || st.bridge || st.steps) continue;
  if (tagsOf.get(st.id)?.footway === "sidewalk" || (!tagsOf.has(st.id) && prev)) mapped.push(...ribbon(st.points, 1.3, false));
}
let walk = union([...kerbL, ...mapped]);
// slots too narrow to be anything else — between a kerb and its mapped pavement, a pavement and a house, two carriageways — are pavement
walk = grow(grow(union([...walk, ...road, ...houses]), 1.8), -1.8);
walk = meet(walk, grow(union([...kerbL, ...mapped]), 2.4)); // beside the roads, not in every alley
walk = minus(walk, union([...road, ...openings, ...houses, ...lawns]));
walk = meet(grow(grow(walk, -0.12), 0.12), land);

const r2 = (v: number) => Math.round(v * 100) / 100;
/** a region as polygons with their holes, cleaned, with a point at least every `every` metres where the edge matters */
const polys = (region: Region, least: number): Poly[] => {
  const c = new Clipper();
  c.AddPaths(region, PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  const ringOf = (p: Path): XZ[] => (Clipper.CleanPolygon(p, 0.03 * K) as Path).map((q) => [r2(q.X / K), r2(q.Y / K)] as XZ);
  const areaOf = (r: XZ[]) => Math.abs(r.reduce((s, [x, z], i) => s + x * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * z, 0)) / 2;
  const out: Poly[] = [];
  const visit = (n: { Contour(): Path; Childs(): never[]; IsHole(): boolean }) => {
    if (!n.IsHole() && n.Contour().length) {
      const outer = ringOf(n.Contour());
      if (outer.length >= 3 && areaOf(outer) >= least) out.push([outer, ...(n.Childs() as { Contour(): Path }[]).map((h) => ringOf(h.Contour())).filter((h) => h.length >= 3 && areaOf(h) > 0.3)]);
    }
    for (const ch of n.Childs()) visit(ch);
  };
  visit(tree as never);
  return out;
};
roads.road = polys(road, 4);
roads.walk = polys(walk, 1.5);

/* ---- what is on them ------------------------------------------------------------ */

const KIND: [string, string | null, NodeKind][] = [
  ["highway", "traffic_signals", "signal"], ["highway", "crossing", "crossing"], ["highway", "give_way", "giveway"], ["highway", "stop", "stop"], ["highway", "bus_stop", "bus"],
  ["amenity", "bench", "bench"], ["amenity", "waste_basket", "bin"], ["amenity", "bicycle_parking", "bikes"], ["barrier", "bollard", "bollard"],
];
const nodes: RoadNode[] = [];
for (const n of rawNodes) {
  const k = KIND.find(([key, v]) => n.t[key] === v)?.[2];
  if (!k) continue;
  if (k === "bench" || k === "bin" || k === "bikes" || k === "bollard" || k === "bus") {
    if (!inside(land, n.at) || inside(houses, n.at)) continue;
    if (k !== "bollard" && inside(road, n.at)) continue;
    nodes.push({ k, at: n.at, ...(k === "bus" && n.t.name ? { name: n.t.name } : {}) });
    continue;
  }
  // on a road, or it is a signal of some street the town does not have
  let best: { id: number; s: number; d: number; oneway: boolean; length: number } | null = null;
  for (const l of index.near(...n.at)) {
    const p = project(l, ...n.at);
    if (p.d < (best?.d ?? 0.8)) best = { id: l.st.id, s: p.s, d: p.d, oneway: !!l.way.oneway, length: l.length };
  }
  if (!best) continue;
  const told = n.t.direction ?? n.t["traffic_signals:direction"];
  // a give-way or stop with no direction said holds the traffic towards the nearer end of its way
  const dir = best.oneway || told === "forward" ? 1 : told === "backward" ? -1 : k === "giveway" || k === "stop" ? (best.s > best.length / 2 ? 1 : -1) : undefined;
  const node: RoadNode = { k, at: n.at, way: best.id, s: r2(best.s), ...(dir ? { dir } : {}) };
  if (k === "crossing") {
    const lights = n.t.crossing === "traffic_signals" || n.t["crossing:signals"] === "yes";
    const marks = n.t["crossing:markings"];
    // zebra where it is said to be, and at signals; one marked with dots or not at all has none
    node.zebra = marks === "zebra" || marks === "yes" || (!marks && /^(marked|zebra|uncontrolled|traffic_signals)$/.test(n.t.crossing ?? "")) || (!marks && lights);
    if (lights) node.lights = true;
  }
  nodes.push(node);
}
// an area with no road data here keeps its own
if (prev && have < cfg.areas.length) for (const n of prev.nodes) if (!nodes.some((m) => Math.hypot(m.at[0] - n.at[0], m.at[1] - n.at[1]) < 0.05 && m.k === n.k)) nodes.push(n);
roads.nodes = nodes;

writeFileSync(OUT, JSON.stringify(roads));

const km = (f: (l: (typeof index.lines)[number]) => boolean) => (index.lines.filter(f).reduce((s, l) => s + l.length, 0) / 1000).toFixed(1);
const count = (k: NodeKind) => nodes.filter((n) => n.k === k).length;
console.log(`[roads] ${km(() => true)} km of car road: ${km((l) => !!l.way.oneway)} km one-way, ${km((l) => (l.way.lanes ?? 0) >= 2)} km of two lanes or more; lanes said for ${index.lines.filter((l) => l.way.lanes).length} of ${index.lines.length} ways, a limit for ${index.lines.filter((l) => l.way.speed).length}`);
console.log(`[roads] ${count("crossing")} crossings (${nodes.filter((n) => n.zebra).length} painted), ${count("signal")} signals, ${count("giveway")} give-ways, ${count("bus")} bus stops, ${count("bench")} benches, ${count("bin")} bins, ${count("bikes")} cycle stands, ${count("bollard")} bollards`);
console.log(`[roads] ${corners.length} road ends at junctions; ${roads.road.length} carriageways, ${roads.walk.length} pavements → ${OUT} (${(JSON.stringify(roads).length / 1024).toFixed(0)} KB)`);
const wide = index.lines.filter((l) => l.way.lanes && Math.abs(carriageway(l.st, l.way) - l.st.width) > 0.01).length;
if (wide) console.warn(`[roads] ${wide} roads whose width is not their lanes'`);
const inHouse = index.lines.reduce((s, l) => s + l.st.points.filter((p) => !l.st.bridge && inside(houses, p)).length, 0);
if (inHouse) console.warn(`[roads] ${inHouse} road points stand inside a house`);
