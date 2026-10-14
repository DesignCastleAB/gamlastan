/**
 * `pnpm city:build` — Gamla Stan, from OpenStreetMap, as the engine reads it.
 *
 * Reads assets-src/osm/{gamla-stan,islands}.json (scripts/city/osm-fetch.mjs,
 * osm-islands.mjs) and writes world/gamla-stan.json: the islands' outlines,
 * every building and building part standing on them with its real footprint,
 * height, floors, roof shape and colours, and every street, alley, square and
 * flight of steps — in metres, +x east, -z north, the origin on Stortorget.
 *
 * Only what stands on Stadsholmen, Riddarholmen, Helgeandsholmen and
 * Strömsborg is kept: the city is Gamla Stan and nothing else.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SkeletonBuilder as Builder } from "straight-skeleton";
import { QUAY, bilinear, decodeGrid, encodeGrid, type TerrainGrid } from "../../engine/city/terrain";

type XZ = [number, number];
interface OsmNode {
  lat: number;
  lon: number;
}
interface OsmMember {
  type: string;
  role: string;
  geometry?: OsmNode[];
}
interface OsmElement {
  type: "way" | "relation" | "node";
  id: number;
  tags?: Record<string, string>;
  geometry?: OsmNode[];
  members?: OsmMember[];
}

const web = resolve(__dirname, "../..");
const raw = JSON.parse(readFileSync(resolve(web, "assets-src/osm/gamla-stan.json"), "utf8")) as { elements: OsmElement[] };
const islandsRaw = JSON.parse(readFileSync(resolve(web, "assets-src/osm/islands.json"), "utf8")) as { elements: OsmElement[] };

/* ---- the frame ---------------------------------------------------------- */

export const ORIGIN = { lat: 59.32505, lon: 18.07068 };
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const toXZ = (n: OsmNode): XZ => [+((n.lon - ORIGIN.lon) * M_PER_DEG_LON).toFixed(2), +(-(n.lat - ORIGIN.lat) * M_PER_DEG_LAT).toFixed(2)];

/* ---- geometry helpers ----------------------------------------------------- */

function area(poly: XZ[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
}

function centroid(poly: XZ[]): XZ {
  let x = 0;
  let z = 0;
  for (const p of poly) {
    x += p[0];
    z += p[1];
  }
  return [x / poly.length, z / poly.length];
}

function inside(p: XZ, poly: XZ[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Open ring without the repeated closing point, wound counter-clockwise (seen from above, +x east, -z north). */
function ring(nodes: OsmNode[]): XZ[] {
  const pts = nodes.map(toXZ);
  if (pts.length > 1 && pts[0]![0] === pts.at(-1)![0] && pts[0]![1] === pts.at(-1)![1]) pts.pop();
  return area(pts) < 0 ? pts.reverse() : pts;
}

/** Join a relation's outer ways end to end into closed rings. */
function assemble(members: OsmMember[], role = "outer"): XZ[][] {
  const segs = members.filter((m) => m.role === role && m.geometry?.length).map((m) => m.geometry!.map(toXZ));
  const rings: XZ[][] = [];
  const key = (p: XZ) => `${p[0]},${p[1]}`;
  while (segs.length) {
    let cur = segs.shift()!;
    let guard = 0;
    while (key(cur[0]!) !== key(cur.at(-1)!) && guard++ < 1000) {
      const i = segs.findIndex((s) => key(s[0]!) === key(cur.at(-1)!) || key(s.at(-1)!) === key(cur.at(-1)!));
      if (i < 0) break;
      const s = segs.splice(i, 1)[0]!;
      cur = cur.concat(key(s[0]!) === key(cur.at(-1)!) ? s.slice(1) : s.reverse().slice(1));
    }
    if (cur.length > 3) {
      cur.pop();
      rings.push(area(cur) < 0 ? cur.reverse() : cur);
    }
  }
  return rings;
}

const num = (v: string | undefined) => {
  if (!v) return undefined;
  const n = parseFloat(v.replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
};

/* ---- the islands ---------------------------------------------------------- */

const islands = islandsRaw.elements.flatMap((e) =>
  (e.type === "way" ? [ring(e.geometry!)] : assemble(e.members ?? [])).map((outline) => ({ name: e.tags?.name ?? "", outline })),
);
const onIslands = (p: XZ) => islands.some((i) => inside(p, i.outline));

/* ---- buildings -------------------------------------------------------------- */

export interface CityBuilding {
  id: number;
  name?: string;
  outline: XZ[];
  holes?: XZ[][];
  /** metres from the ground to the top of the roof */
  height: number;
  /** metres from the ground to where this part starts (a tower on a roof) */
  minHeight: number;
  /** metres of that height taken by the roof */
  roofHeight: number;
  levels?: number;
  roofShape: string;
  roofColour?: string;
  colour?: string;
  roofMaterial?: string;
  /** a church, palace, tower: its height and look are its own */
  kind: string;
  part: boolean;
  /**
   * The roof's straight skeleton (CGAL, via straight-skeleton): `v` are
   * [x, z, t] with t the distance in from the eaves, `f` the faces — one per
   * outline edge — as indices into `v`. A pitched roof of any outline, hips and
   * ridges where a roofer would put them; the engine lifts each vertex by t.
   */
  roof?: { v: [number, number, number][]; f: number[][] };
  /** the ground it stands on, metres over the water: the lowest corner of its outline (see "the ground") */
  base?: number;
}

const STOREY = 3.2;
const buildings: CityBuilding[] = [];
for (const e of raw.elements) {
  const t = e.tags ?? {};
  const isPart = !!t["building:part"] && t["building:part"] !== "no";
  if (!t.building && !isPart) continue;
  if (t.building === "no" || t.building === "roof" || t["location"] === "underground") continue;
  const outlines = e.type === "way" && e.geometry ? [ring(e.geometry)] : assemble(e.members ?? []);
  const holes = e.type === "relation" ? assemble(e.members ?? [], "inner") : [];
  for (const outline of outlines) {
    if (outline.length < 3 || Math.abs(area(outline)) < 6) continue;
    if (!onIslands(centroid(outline))) continue;
    const levels = num(t["building:levels"]);
    const roofLevels = num(t["roof:levels"]) ?? 0;
    const minLevel = num(t["building:min_level"]) ?? 0;
    let height = num(t.height) ?? (levels !== undefined ? (levels + roofLevels) * STOREY + 1.5 : undefined);
    const kind = t.building === "church" || t.amenity === "place_of_worship" ? "church" : t.building === "palace" || t.historic === "castle" ? "palace" : t["building:part"] === "tower" || t.man_made === "tower" ? "tower" : "house";
    // Gamla Stan's merchant houses are four to six storeys: an untagged house is given five
    if (height === undefined) height = kind === "church" ? 22 : 5 * STOREY + 1.5;
    const roofShape = t["roof:shape"] ?? (kind === "house" ? "gabled" : "hipped");
    const roofHeight = num(t["roof:height"]) ?? (roofShape === "flat" ? 0 : roofLevels ? roofLevels * STOREY : Math.min(8, Math.max(2.5, height * 0.25)));
    buildings.push({
      id: e.id,
      ...(t.name ? { name: t.name } : {}),
      outline,
      ...(holes.length ? { holes } : {}),
      height: +height.toFixed(2),
      minHeight: +(num(t.min_height) ?? minLevel * STOREY).toFixed(2),
      roofHeight: +roofHeight.toFixed(2),
      ...(levels !== undefined ? { levels } : {}),
      roofShape,
      ...(t["roof:colour"] ? { roofColour: t["roof:colour"] } : {}),
      ...(t["building:colour"] ? { colour: t["building:colour"] } : {}),
      ...(t["roof:material"] ? { roofMaterial: t["roof:material"] } : {}),
      kind,
      part: isPart,
    });
  }
}

// Simple 3D Buildings: where a building is drawn in parts, draw the parts and not the whole
const parts = buildings.filter((b) => b.part);
// a part belongs to a building when most of its corners lie in (or on) the building's outline — its
// centroid is not enough: an L-shaped part's centroid can fall outside the very building it rebuilds
function near(p: XZ, poly: XZ[], tol = 0.6): boolean {
  if (inside(p, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i]!;
    const [bx, bz] = poly[(i + 1) % poly.length]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(ax + dx * t - p[0], az + dz * t - p[1]) < tol) return true;
  }
  return false;
}
const partOf = (p: { outline: XZ[] }, b: { outline: XZ[] }) => p.outline.filter((v) => near(v, b.outline)).length >= p.outline.length * 0.8;
const whole = buildings.filter((b) => !b.part && !parts.some((p) => partOf(p, b) && Math.abs(area(p.outline)) > 0.15 * Math.abs(area(b.outline))));
// a part left inside a building still standing, from the ground at the same height, only doubles its walls
const doubles = (p: CityBuilding, b: CityBuilding) => p.minHeight < 0.5 && Math.abs(p.height - b.height) < 1.5 && partOf(p, b);
// and one wholly inside it, below its eaves and not in a courtyard, is never seen: where its walls run
// along the building's they share a plane with them and flicker (the palace's wings, drawn inside it)
const hidden = (p: CityBuilding, b: CityBuilding) => {
  const c: XZ = [p.outline.reduce((s, v) => s + v[0], 0) / p.outline.length, p.outline.reduce((s, v) => s + v[1], 0) / p.outline.length];
  return p.height <= b.height - b.roofHeight + 0.5 && p.outline.every((v) => near(v, b.outline)) && !(b.holes ?? []).some((h) => inside(c, h));
};
const kept = [...whole, ...parts.filter((p) => !whole.some((b) => doubles(p, b) || hidden(p, b)))];

// A part with another stacked on it (a tower's body under its lantern, a pedestal under a dome) is a
// pedestal: its walls go straight up to where the upper part begins and its top is flat. Left with a
// roof of its own, the walls stop a roof's height short and the upper part hangs over the ridge.
for (const b of kept) {
  if (b.roofShape === "flat") continue;
  const top = b.height - b.roofHeight;
  const above = kept.filter((p) => p !== b && p.minHeight > b.minHeight + 1 && p.minHeight >= top - 1 && p.minHeight <= b.height + 1 && inside(centroid(p.outline), b.outline));
  if (!above.length) continue;
  b.height = Math.max(...above.map((p) => p.minHeight));
  b.roofShape = "flat";
  b.roofHeight = 0;
}

/* ---- streets, squares, steps ---------------------------------------------- */

export interface CityStreet {
  id: number;
  name?: string;
  kind: string;
  points: XZ[];
  width: number;
  steps: boolean;
  bridge: boolean;
}

const WIDTH: Record<string, number> = {
  trunk: 12, trunk_link: 8, secondary: 10, secondary_link: 7, tertiary: 8, tertiary_link: 6, unclassified: 6, residential: 6,
  service: 4.5, pedestrian: 5, living_street: 5, footway: 3, path: 2.5, cycleway: 2.5, steps: 2.5, road: 6,
};
const streets: CityStreet[] = [];
const squares: { id: number; name?: string; outline: XZ[] }[] = [];
for (const e of raw.elements) {
  const t = e.tags ?? {};
  if (e.type !== "way" || !e.geometry) continue;
  const closedArea = t.area === "yes" || t["area:highway"] || t.place === "square";
  if (closedArea && (t.highway === "pedestrian" || t["area:highway"] || t.place === "square")) {
    const outline = ring(e.geometry);
    if (onIslands(centroid(outline))) squares.push({ id: e.id, ...(t.name ? { name: t.name } : {}), outline });
    continue;
  }
  if (!t.highway || !(t.highway in WIDTH) || t.tunnel === "yes" || t.highway === "platform") continue;
  const pts = e.geometry.map(toXZ);
  // a street belongs to the old town when most of it does, or it is a bridge that lands on it
  const on = pts.filter(onIslands).length;
  if (on < pts.length * 0.5 && !(t.bridge && on > 0)) continue;
  streets.push({
    id: e.id,
    ...(t.name ? { name: t.name } : {}),
    kind: t.highway,
    points: pts,
    width: num(t.width) ?? WIDTH[t.highway]!,
    steps: t.highway === "steps",
    bridge: !!t.bridge && t.bridge !== "no",
  });
}

/* ---- trees ------------------------------------------------------------------- */

// the real trees (scripts/city/osm-trees.mjs), on the islands and not inside a house; nearest the
// middle of the town first, so the lead trees fill the town from its heart outwards
const treesRaw = JSON.parse(readFileSync(resolve(web, "assets-src/osm/trees.json"), "utf8")) as { elements: (OsmNode & { id: number; type: string })[] };
type TreeKind = "mapped" | "park" | "quay" | "square" | "open";
const trees: { id: number; at: XZ; kind: TreeKind }[] = treesRaw.elements
  .filter((e) => e.type === "node")
  .map((e) => ({ id: e.id, at: toXZ(e), kind: "mapped" as TreeKind }))
  .filter((t) => onIslands(t.at) && !kept.some((b) => !b.part && inside(t.at, b.outline)))
  .sort((a, b) => Math.hypot(...a.at) - Math.hypot(...b.at));

/* ---- greenery ---------------------------------------------------------------- */

// The mapped trees are few; the town is planted beyond them, by rule, so it has green as well as
// stone: the parks and lawns OpenStreetMap maps, with trees through them;
// an avenue along every quay; trees ringing the larger squares, in beds; and a tree on a lawn
// wherever the ground is open — clear of houses, streets and the water's edge.
const greens = raw.elements
  .filter((e) => e.type === "way" && e.geometry && (e.tags?.leisure === "park" || e.tags?.leisure === "garden" || e.tags?.landuse === "grass"))
  .map((e) => ({ id: e.id, ...(e.tags?.name ? { name: e.tags.name } : {}), outline: ring(e.geometry!) }))
  .filter((g) => g.outline.length >= 3 && onIslands(centroid(g.outline)));

/** segments in 12 m cells, for "how far is the nearest wall / street / shore" */
class SegIndex {
  private readonly cells = new Map<string, [XZ, XZ, number][]>();
  private static key(x: number, z: number) {
    return `${Math.floor(x / 12)},${Math.floor(z / 12)}`;
  }
  add(a: XZ, b: XZ, pad = 0) {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6) + 1;
    const seen = new Set<string>();
    for (let i = 0; i <= steps; i++) {
      const k = SegIndex.key(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps);
      if (seen.has(k)) continue;
      seen.add(k);
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push([a, b, pad]);
    }
  }
  /** distance to the nearest segment, less its pad, looking a cell around; Infinity past that */
  dist(p: XZ): number {
    let best = Infinity;
    const [cx, cz] = [Math.floor(p[0] / 12), Math.floor(p[1] / 12)];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const [a, b, pad] of this.cells.get(`${cx + dx},${cz + dz}`) ?? []) {
          const vx = b[0] - a[0];
          const vz = b[1] - a[1];
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / (vx * vx + vz * vz || 1)));
          best = Math.min(best, Math.hypot(a[0] + vx * t - p[0], a[1] + vz * t - p[1]) - pad);
        }
    return best;
  }
}
const walls = new SegIndex();
for (const b of kept) if (b.minHeight < 0.5) b.outline.forEach((p, i) => walls.add(p, b.outline[(i + 1) % b.outline.length]!));
const roads = new SegIndex();
for (const st of streets) for (let i = 1; i < st.points.length; i++) roads.add(st.points[i - 1]!, st.points[i]!, st.width / 2);
const shore = new SegIndex();
for (const isl of islands) isl.outline.forEach((p, i) => shore.add(p, isl.outline[(i + 1) % isl.outline.length]!));
const inHouse = (p: XZ) => kept.some((b) => b.minHeight < 0.5 && inside(p, b.outline));
const inSquare = (p: XZ) => squares.some((q) => inside(p, q.outline));

let plantedId = -1;
const jitter = (seed: number) => {
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};
const plant = (at: XZ, kind: TreeKind, spacing = 6) => {
  if (!onIslands(at) || inHouse(at)) return false;
  if (trees.some((t) => Math.hypot(t.at[0] - at[0], t.at[1] - at[1]) < spacing)) return false;
  trees.push({ id: plantedId--, at: [+at[0].toFixed(2), +at[1].toFixed(2)], kind });
  return true;
};

// parks: trees through them on a jittered 8 m grid, clear of walls
for (const g of greens) {
  const xs = g.outline.map((p) => p[0]);
  const zs = g.outline.map((p) => p[1]);
  for (let x = Math.min(...xs) + 4; x < Math.max(...xs); x += 8)
    for (let z = Math.min(...zs) + 4; z < Math.max(...zs); z += 8) {
      const p: XZ = [x + (jitter(x * 3 + z) - 0.5) * 4, z + (jitter(x + z * 7) - 0.5) * 4];
      if (inside(p, g.outline) && walls.dist(p) > 3 && roads.dist(p) > 1) plant(p, "park", 7);
    }
}
// quays: along every shore, 4 m in, every 10 m, where there is room between the water and the houses
for (const isl of islands) {
  const o = isl.outline;
  let carry = 0;
  for (let i = 0; i < o.length; i++) {
    const a = o[i]!;
    const b = o[(i + 1) % o.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.01) continue;
    const [tx, tz] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    for (let d = carry; d < len; d += 10) {
      // inward is to the left of a counter-clockwise ring in (x, z): (-tz, tx) … or its opposite; try both
      for (const s of [1, -1]) {
        const p: XZ = [a[0] + tx * d - tz * 4 * s, a[1] + tz * d + tx * 4 * s];
        if (!onIslands(p)) continue;
        if (walls.dist(p) > 4 && shore.dist(p) > 3 && roads.dist(p) > -0.5) plant(p, "quay", 8);
        break;
      }
    }
    carry = (((carry - len) % 10) + 10) % 10;
  }
}
// squares: a ring of trees 3 m in from the edge of every square of any size, clear of the doors
for (const q of squares) {
  if (Math.abs(area(q.outline)) < 500) continue;
  const inner = q.outline.map((p) => p);
  const c = centroid(inner);
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i]!;
    const b = inner[(i + 1) % inner.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = 4; d < len - 2; d += 9) {
      const e: XZ = [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len];
      const k = Math.hypot(c[0] - e[0], c[1] - e[1]) || 1;
      const p: XZ = [e[0] + ((c[0] - e[0]) / k) * 3, e[1] + ((c[1] - e[1]) / k) * 3];
      if (inside(p, q.outline) && walls.dist(p) > 3.5) plant(p, "square", 8);
    }
  }
}
// open ground: a jittered 11 m grid over the islands, wherever it is clear of everything
{
  const all = islands.flatMap((i) => i.outline);
  const xs = all.map((p) => p[0]);
  const zs = all.map((p) => p[1]);
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 11)
    for (let z = Math.min(...zs); z < Math.max(...zs); z += 11) {
      const p: XZ = [x + (jitter(x * 5 + z * 3) - 0.5) * 6, z + (jitter(x * 2 + z * 11) - 0.5) * 6];
      if (!onIslands(p) || inSquare(p)) continue;
      if (walls.dist(p) > 5.5 && roads.dist(p) > 2.5 && shore.dist(p) > 3.5) plant(p, "open", 8);
    }
}
// ground under the planted trees: a lawn round the open-ground and park trees, a bed round the others
const beds = trees
  .filter((t) => t.kind !== "mapped" || roads.dist(t.at) > 2)
  .map((t) => ({ at: t.at, r: t.kind === "open" || t.kind === "park" ? 4.5 : 1.4, lawn: t.kind === "open" || t.kind === "park" }));

let terrainOut: TerrainGrid | null = null;
/* ---- the ground ------------------------------------------------------------- */

// Gamla Stan is a hill: Stadsholmen rises from its quays, two or three metres over the water, to
// Stortorget and Storkyrkan on its crown, fifteen metres up; Riddarholmen and Helgeandsholmen are low
// and gentle. There is no elevation model in the repo, so the ground is worked out from what is known
// of it: the heights below, pinned on the streets and squares OpenStreetMap names, the water's edge at
// the quay's height all round, and everything between them filled in as smoothly as it can be — the
// membrane (Laplace) solution through the pins, softened a little so no street is a crease. What that
// makes of the brinken and the stepped gränder follows from the streets at their two ends, as it does
// on the ground: Mårten Trotzigs gränd climbs from Västerlånggatan to Prästgatan because they differ.
//
// The heights are metres over Saltsjön (≈ RH 2000 zero), estimates to a metre or so, not survey:
// Stockholm stads höjddata / Lantmäteriet's terrain model put Stortorget at about 15 m and the
// Storkyrkan hill at about 16 m, the palace courtyards (Inre and Yttre borggården) at 14–15 m,
// Västerlånggatan and Österlånggatan (the old shore streets) at 5–9 m, Skeppsbron, Kornhamnstorg and
// the Riddarholmen quays at 2–3 m, Birger Jarls torg at about 6–7 m and Helgeandsholmen at 3–4 m. The
// quay's own height (`QUAY`) keeps the water's edge where the flat town had it, so the harbour and the
// water are untouched.
//
// Out: `terrain`, a grid of 4 m cells over the islands (engine/city/terrain.ts reads it back, bilinear),
// and every building's `base` — the ground at the lowest corner of its outline, shared by a building
// and the parts stacked on it so a tower stands on its church.
{
  const CELL = 4;
  type Pin = { street: string; h: number | [number, number, number][] } | { square: string; h: number } | { at: XZ; r: number; h: number };
  const PINS: Pin[] = [
    // the quays and the quay roads, at the water
    { street: "Skeppsbron", h: 2.6 },
    { street: "Skeppsbrokajen", h: 2.4 },
    { street: "Slottskajen", h: 3.0 },
    { street: "Munkbroleden", h: 2.5 },
    { street: "Munkbron", h: 3.0 },
    { street: "Munkbrohamnen", h: 2.4 },
    { street: "Norra Riddarholmshamnen", h: 2.6 },
    { street: "Södra Riddarholmshamnen", h: 2.6 },
    { street: "Riddarhuskajen", h: 2.8 },
    { street: "Kornhamnstorg", h: 3.2 },
    { square: "Kornhamnstorg", h: 3.2 },
    { square: "Mälartorget", h: 3.8 },
    { square: "Munkbrohamnen", h: 2.4 },
    { square: "Evert Taubes Terrass", h: 2.6 },
    // the western shore streets, low along the Mälaren side
    { street: "Lilla Nygatan", h: 4.0 },
    { street: "Stora Nygatan", h: [[-222, -76, 4.5], [-149, 11, 6], [16, 212, 5.5]] },
    { square: "Västermur", h: 4 },
    // the medieval shore streets either side of the ridge, highest where the hill is
    { street: "Västerlånggatan", h: [[-117, -186, 5.5], [-106, -90, 7], [-73, 11, 8.5], [13, 124, 8.5], [88, 223, 6.5], [159, 242, 5.5]] },
    { street: "Österlånggatan", h: [[158, -124, 7], [186, 3, 5.5], [171, 152, 5], [165, 225, 5]] },
    { square: "Järntorget", h: 5.5 },
    // the ridge: Prästgatan along its west flank, Svartmangatan and Köpmangatan down its spine from Stortorget
    { street: "Prästgatan", h: [[-94, -135, 10], [-63, -7, 12], [23, 116, 11], [111, 208, 8], [166, 213, 7]] },
    { street: "Svartmangatan", h: [[24, 11, 14.5], [62, 79, 13], [144, 173, 9], [163, 176, 8]] },
    { street: "Köpmangatan", h: [[34, -5, 14.5], [154, -5, 10.5]] },
    { square: "Köpmantorget", h: 10 },
    { square: "Brända Tomten", h: 12.5 },
    { square: "Tyska Brunnsplan", h: 10.5 },
    { square: "Gåstorget", h: 6.5 },
    { square: "Vera Siöcronas Torg", h: 7 },
    // the crown: Stortorget, Storkyrkan and the palace on the hill's northern shoulder
    { square: "Stortorget", h: 15 },
    { at: [-45, -72], r: 10, h: 16 },
    { street: "Källargränd", h: [[26, -68, 14.5], [33, -19, 15]] },
    { street: "Trädgårdsgatan", h: 14 },
    { square: "Yttre borggården", h: 14.5 },
    { square: "Inre borggården", h: 15 },
    { square: "Högvaktsterrassen", h: 14 },
    // Slottsbacken climbs from Skeppsbron to the palace; Lejonbacken from Slottskajen to its north front
    { street: "Slottsbacken", h: [[219, -185, 3.5], [122, -131, 8.5], [35, -97, 14]] },
    { street: "Lejonbacken", h: [[125, -314, 3], [20, -251, 6], [-69, -198, 8]] },
    { square: "Mynttorget", h: 6 },
    { square: "Brantingtorget", h: 5 },
    { street: "Riddarhustorget", h: 4.5 },
    // Helgeandsholmen, low
    { street: "Riksgatan", h: 3.5 },
    { street: "Riksplan", h: 3.2 },
    // Riddarholmen: a gentle rise to its church
    { square: "Birger Jarls Torg", h: 6.5 },
    { at: [-371, 48], r: 10, h: 7 },
    { street: "Arkivgatan", h: 5.5 },
  ];

  // the grid: the islands' bounds and a margin, on 4 m nodes
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const i of islands)
    for (const [x, z] of i.outline) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  const x0 = Math.floor((minX - 12) / CELL) * CELL;
  const z0 = Math.floor((minZ - 12) / CELL) * CELL;
  const nx = Math.ceil((maxX + 12 - x0) / CELL) + 1;
  const nz = Math.ceil((maxZ + 12 - z0) / CELL) + 1;
  const N = nx * nz;
  const land = new Uint8Array(N);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) land[j * nx + i] = onIslands([x0 + i * CELL, z0 + j * CELL]) ? 1 : 0;

  // the pins, onto the nodes they fall nearest (averaged where two meet)
  const sum = new Float64Array(N);
  const cnt = new Float64Array(N);
  const pin = (x: number, z: number, h: number) => {
    const i = Math.round((x - x0) / CELL);
    const j = Math.round((z - z0) / CELL);
    if (i < 0 || j < 0 || i >= nx || j >= nz || !land[j * nx + i]) return;
    sum[j * nx + i] = sum[j * nx + i]! + h;
    cnt[j * nx + i] = cnt[j * nx + i]! + 1;
  };
  /** a profile's height at p: the nearest point on its polyline of [x, z, h] anchors, interpolated */
  const along = (prof: [number, number, number][], p: XZ) => {
    let best = Infinity;
    let h = prof[0]![2];
    for (let k = 1; k < prof.length; k++) {
      const [ax, az, ah] = prof[k - 1]!;
      const [bx, bz, bh] = prof[k]!;
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(ax + dx * t - p[0], az + dz * t - p[1]);
      if (d < best) {
        best = d;
        h = ah + (bh - ah) * t;
      }
    }
    return h;
  };
  const trace = (pts: XZ[], h: (p: XZ) => number, closed = false) => {
    const r = closed ? [...pts, pts[0]!] : pts;
    for (let k = 1; k < r.length; k++) {
      const [ax, az] = r[k - 1]!;
      const [bx, bz] = r[k]!;
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
      for (let s = 0; s <= n; s++) {
        const p: XZ = [ax + ((bx - ax) * s) / n, az + ((bz - az) * s) / n];
        pin(p[0], p[1], h(p));
      }
    }
  };
  let pinned = 0;
  for (const p of PINS) {
    if ("street" in p) {
      const ways = streets.filter((s) => s.name === p.street && !s.bridge);
      if (!ways.length) console.warn(`[ground] no street ${p.street}`);
      const h = p.h;
      for (const w of ways) trace(w.points, (q) => (typeof h === "number" ? h : along(h, q)));
    } else if ("square" in p) {
      const sq = squares.filter((s) => s.name === p.square);
      if (!sq.length) console.warn(`[ground] no square ${p.square}`);
      for (const s of sq) {
        trace(s.outline, () => p.h, true);
        for (let j = 0; j < nz; j++)
          for (let i = 0; i < nx; i++) if (inside([x0 + i * CELL, z0 + j * CELL], s.outline)) pin(x0 + i * CELL, z0 + j * CELL, p.h);
      }
    } else {
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) if (Math.hypot(x0 + i * CELL - p.at[0], z0 + j * CELL - p.at[1]) <= p.r) pin(x0 + i * CELL, z0 + j * CELL, p.h);
    }
  }

  // the membrane: water nodes at the quay, pinned nodes at their pins, the rest the mean of their neighbours
  const h = new Float64Array(N).fill(QUAY);
  const fixed = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    if (!land[k]) fixed[k] = 1;
    else if (cnt[k]) {
      h[k] = sum[k]! / cnt[k]!;
      fixed[k] = 1;
      pinned++;
    }
  }
  const mean = (k: number, i: number, j: number) => {
    let s = 0;
    let n = 0;
    if (i > 0) (s += h[k - 1]!), n++;
    if (i < nx - 1) (s += h[k + 1]!), n++;
    if (j > 0) (s += h[k - nx]!), n++;
    if (j < nz - 1) (s += h[k + nx]!), n++;
    return s / n;
  };
  let iters = 0;
  for (let delta = Infinity; delta > 1e-5 && iters < 20_000; iters++) {
    delta = 0;
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (fixed[k]) continue;
        const next = h[k]! + 1.9 * (mean(k, i, j) - h[k]!);
        delta = Math.max(delta, Math.abs(next - h[k]!));
        h[k] = next;
      }
  }
  // softened: a few passes that ease every land node, pins too, towards its neighbours — the creases a
  // pinned line leaves in a membrane round off, the pins move by centimetres; the water's edge stays put
  for (let pass = 0; pass < 4; pass++) {
    const prev = h.slice();
    for (let j = 1; j < nz - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const k = j * nx + i;
        if (!land[k]) continue;
        h[k] = 0.5 * prev[k]! + 0.125 * (prev[k - 1]! + prev[k + 1]! + prev[k - nx]! + prev[k + nx]!);
      }
  }
  const grid = { x0, z0, cell: CELL, nx, nz, cm: encodeGrid(h) };
  terrainOut = grid;

  // every building's ground, from the grid as the engine will read it
  const g = decodeGrid(grid);
  const lowest = (b: CityBuilding) => Math.min(...b.outline.map(([x, z]) => bilinear(grid, g, x, z)));
  const base = new Map(kept.map((b) => [b, lowest(b)]));
  // a part and whatever it stands on or in share the lowest ground of them all
  const parent = new Map(kept.map((b) => [b, b]));
  const root = (b: CityBuilding): CityBuilding => {
    let r = b;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const p of kept) {
    if (!p.part) continue;
    for (const b of kept) {
      if (b === p || !(partOf(p, b) || inside(centroid(p.outline), b.outline) || partOf(b, p))) continue;
      const rp = root(p);
      const rb = root(b);
      if (rp !== rb) parent.set(rp, rb);
    }
  }
  const groupBase = new Map<CityBuilding, number>();
  for (const b of kept) groupBase.set(root(b), Math.min(groupBase.get(root(b)) ?? Infinity, base.get(b)!));
  for (const b of kept) b.base = +groupBase.get(root(b))!.toFixed(2);

  let top = -Infinity;
  for (let k = 0; k < N; k++) if (land[k]) top = Math.max(top, h[k]!);
  console.log(`[ground] ${nx}×${nz} nodes of ${CELL} m, ${pinned} pinned, ${iters} iterations; the ground ${QUAY}–${top.toFixed(1)} m, ${(grid.cm.length / 1024).toFixed(0)} KB`);
}

/* ---- roofs ------------------------------------------------------------------- */

// the skeleton is WebAssembly, loaded once; tsx runs this file as CommonJS, so no top-level await
void (async () => {
  // the package is a web-only Emscripten bundle (its wasm inlined): it asks for `self` and `window`
  const g = globalThis as { self?: unknown; window?: unknown };
  g.self ??= globalThis;
  g.window ??= globalThis;
  const { SkeletonBuilder }: { SkeletonBuilder: typeof Builder } = await import("straight-skeleton");
await SkeletonBuilder.init();
let skeletons = 0;
for (const b of kept) {
  if (b.roofShape === "flat" || b.roofHeight < 0.4) continue;
  // a four-cornered gabled house takes a true gable in the engine; everything else a skeleton
  if (b.outline.length === 4 && /gabled|gambrel|saltbox/.test(b.roofShape)) continue;
  const close = (r: XZ[]) => [...r, r[0]!].map(([x, z]) => [x, z]);
  // the outer ring counter-clockwise (area > 0 in x, z), courtyards clockwise
  const rings = [close(b.outline), ...(b.holes ?? []).map((h) => close(area(h) > 0 ? [...h].reverse() : h))];
  try {
    const sk = SkeletonBuilder.buildFromPolygon(rings as [number, number][][]);
    if (!sk || !sk.polygons.length) continue;
    b.roof = { v: sk.vertices.map(([x, z, t]) => [+x.toFixed(2), +z.toFixed(2), +t.toFixed(3)]), f: sk.polygons };
    skeletons++;
  } catch {
    // an outline CGAL cannot take (self-touching, degenerate): the engine falls back to its own hip
  }
}

/* ---- out --------------------------------------------------------------------- */

const out = {
  attribution: "© OpenStreetMap contributors, ODbL 1.0",
  origin: ORIGIN,
  islands,
  buildings: kept,
  squares,
  streets,
  trees,
  greens,
  beds,
  terrain: terrainOut,
};
writeFileSync(resolve(web, "world/gamla-stan.json"), JSON.stringify(out));
const named = kept.filter((b) => b.name).map((b) => b.name);
console.log(`[city] ${islands.length} islands, ${kept.length} buildings (${parts.length} parts, ${skeletons} skeleton roofs), ${squares.length} squares, ${streets.length} streets, ${trees.length} trees (${["mapped", "park", "quay", "square", "open"].map((k) => `${trees.filter((t) => t.kind === k).length} ${k}`).join(", ")}), ${greens.length} greens`);
console.log(`[city] named: ${[...new Set(named)].slice(0, 14).join(", ")}${named.length > 14 ? " …" : ""}`);
})();
