/**
 * `pnpm city:build` — the city, from OpenStreetMap, as the engine reads it.
 *
 * Reads world/areas.json (the areas the world is made of; scripts/city/areas.mjs
 * says what an area is) and each area's raw data, assets-src/osm/<id>.json
 * (scripts/city/osm-fetch.mjs), and writes world/gamla-stan.json: the land's
 * outlines, every building and building part standing on it with its real
 * footprint, height, floors, roof shape and colours, and every street, alley,
 * square and flight of steps — in metres, +x east, -z north, the origin on
 * Stortorget.
 *
 * Only what stands on the areas' land is kept. Gamla Stan is the first area:
 * Stadsholmen, Riddarholmen, Helgeandsholmen and Strömsborg. `pnpm city:extend`
 * adds another (scripts/city/extend.mjs), and this build then lays it beside
 * the first — the same houses, roofs, ground and trees, by the same rules.
 *
 * Besides the world it writes assets-src/osm/build-report.json: what each area
 * came to, and what it lacks (`pnpm city:check` reads it out).
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SkeletonBuilder as Builder } from "straight-skeleton";
import { QUAY, bilinear, decodeGrid, encodeGrid, type TerrainGrid } from "../../engine/city/terrain";
import { assembleRings, clipToRect, lessTaken, mainlandLand, type Rect } from "./land";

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
  lat?: number;
  lon?: number;
}
/** The world file, as this build writes it and reads it back for the areas it keeps. */
interface World {
  islands: { name: string; outline: XZ[]; area?: string }[];
  buildings: CityBuilding[];
  squares: { id: number; name?: string; outline: XZ[] }[];
  streets: CityStreet[];
  trees?: { id: number; at: XZ; kind: string }[];
  greens?: { id: number; name?: string; outline: XZ[] }[];
  beds?: { at: XZ; r: number; lawn: boolean }[];
}
/** One entry of world/areas.json (scripts/city/areas.mjs checks them). */
interface Area {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  land: { islands?: string[]; mainland?: boolean };
  ground?: { source: "pins" | "google" | "flat"; file?: string };
  roads?: { rule: "tags" | "named"; names?: string[] };
}

const web = resolve(__dirname, "../..");
const cfg = JSON.parse(readFileSync(resolve(web, "world/areas.json"), "utf8")) as { origin: { lat: number; lon: number }; areas: Area[] };
const areas = cfg.areas;
const worldFile = resolve(web, "world/gamla-stan.json");

// An area is built afresh from its raw data, or kept as the world file already has it. Kept: when
// its raw data is not here (a fresh clone has none — assets-src is not in git), or when asked
// (`--keep id,id`, or `--keep-built` for every area the world already holds). `pnpm city:extend`
// keeps them all, so adding an area never moves a stone of the others: OpenStreetMap changes by the
// day, and a town fetched again is not the town that was built, its landmarks' façades included.
const argv = process.argv.slice(2);
const keepAsked = new Set((argv[argv.indexOf("--keep") + 1] ?? "").split(",").filter(() => argv.includes("--keep")));
const prev = existsSync(worldFile) ? (JSON.parse(readFileSync(worldFile, "utf8")) as World) : null;
const prevArea = (i: { area?: string }) => i.area ?? areas[0]!.id;
const frozen = new Set<string>();
const rawOf = new Map<string, OsmElement[]>();
for (const a of areas) {
  const file = resolve(web, `assets-src/osm/${a.id}.json`);
  const built = !!prev?.islands.some((i) => prevArea(i) === a.id);
  if (built && (!existsSync(file) || keepAsked.has(a.id) || argv.includes("--keep-built"))) {
    frozen.add(a.id);
    rawOf.set(a.id, []);
    continue;
  }
  if (!existsSync(file)) throw new Error(`no raw data for ${a.id}: run \`pnpm city:fetch ${a.id}\` first (assets-src/osm/${a.id}.json)`);
  const els = (JSON.parse(readFileSync(file, "utf8")) as { elements: OsmElement[] }).elements;
  // raw data fetched before the areas were: the islands and the trees lay in files of their own
  for (const [legacy, has] of [["islands.json", (e: OsmElement) => /^(island|islet)$/.test(e.tags?.place ?? "")], ["trees.json", (e: OsmElement) => e.tags?.natural === "tree"]] as const) {
    const old = resolve(web, `assets-src/osm/${legacy}`);
    if (a === areas[0] && !els.some(has) && existsSync(old)) els.push(...(JSON.parse(readFileSync(old, "utf8")) as { elements: OsmElement[] }).elements);
  }
  rawOf.set(a.id, els);
}
if (frozen.size) console.log(`[city] kept as built: ${[...frozen].join(", ")}`);
// every area's elements, once each: boxes may overlap, and a street runs from one into the next
const raw: { elements: OsmElement[] } = { elements: [] };
{
  const seen = new Set<string>();
  for (const a of areas)
    for (const e of rawOf.get(a.id)!) {
      const k = `${e.type}/${e.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      raw.elements.push(e);
    }
}

/* ---- the frame ---------------------------------------------------------- */

export const ORIGIN = cfg.origin;
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const toXZ = (n: OsmNode): XZ => [+((n.lon - ORIGIN.lon) * M_PER_DEG_LON).toFixed(2), +(-(n.lat - ORIGIN.lat) * M_PER_DEG_LAT).toFixed(2)];
/** an area's box in the world's metres: x0 west, x1 east, z0 north, z1 south */
const rectOf = ([s, w, n, e]: Area["bbox"]): Rect => {
  const [x0, z1] = toXZ({ lat: s, lon: w });
  const [x1, z0] = toXZ({ lat: n, lon: e });
  return { x0, z0, x1, z1 };
};

/** What the build found wanting, area by area, for build-report.json. */
const notes = new Map<string, string[]>(areas.map((a) => [a.id, []]));
const note = (id: string, line: string) => {
  notes.get(id)!.push(line);
  console.warn(`[${id}] ${line}`);
};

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

/* ---- the land -------------------------------------------------------------- */

// Each area's land, as closed outlines (scripts/city/land.ts): OpenStreetMap's islands by name, or a
// box of the mainland less its water. The engine calls them all islands: ground with a quay round it.
const islands: { name: string; outline: XZ[] }[] = [];
const landArea: string[] = [];
for (const a of areas) {
  const els = rawOf.get(a.id)!;
  const box = rectOf(a.bbox);
  const before = islands.length;
  if (frozen.has(a.id)) {
    for (const i of prev!.islands) {
      if (prevArea(i) !== a.id) continue;
      islands.push({ name: i.name, outline: i.outline });
      landArea.push(a.id);
    }
  } else if (a.land.islands?.length) {
    const names = new Set(a.land.islands);
    const found = new Set<string>();
    for (const e of els) {
      const name = e.tags?.name ?? "";
      if (!/^(island|islet)$/.test(e.tags?.place ?? "") || !names.has(name)) continue;
      found.add(name);
      for (const whole of e.type === "way" ? [ring(e.geometry!)] : assemble(e.members ?? []))
        for (const outline of clipToRect(whole, box)) {
          // an island two areas both name is laid once
          if (islands.some((i) => i.name === name && i.outline.length === outline.length && i.outline[0]![0] === outline[0]![0] && i.outline[0]![1] === outline[0]![1])) continue;
          islands.push({ name, outline });
          landArea.push(a.id);
        }
    }
    for (const n of names) if (!found.has(n)) note(a.id, `no island called "${n}" in OpenStreetMap near this box`);
  } else {
    const coast = els.filter((e) => e.type === "way" && e.geometry && e.tags?.natural === "coastline").map((e) => e.geometry!.map(toXZ));
    const outer: XZ[][] = [];
    const inner: XZ[][] = [];
    let open = 0;
    for (const e of els) {
      if (e.tags?.natural !== "water" || e.tags?.location === "underground") continue;
      if (e.type === "way" && e.geometry) outer.push(ring(e.geometry));
      else if (e.type === "relation") {
        for (const [role, into] of [["outer", outer], ["inner", inner]] as const) {
          const r = assembleRings((e.members ?? []).filter((m) => m.role === role && m.geometry?.length).map((m) => m.geometry!.map(toXZ)));
          into.push(...r.rings);
          if (role === "outer") open += r.open;
        }
      }
    }
    const dry = els.filter((e) => e.type === "way" && e.geometry && e.tags?.building && e.tags.building !== "no").map((e) => centroid(e.geometry!.map(toXZ)));
    const made = mainlandLand(box, coast, { outer, inner }, dry);
    if (open) note(a.id, `${open} stretch(es) of a lake's or river's edge do not close in the data: water there may be drawn as land`);
    if (made.loose) note(a.id, `${made.loose} stretch(es) of coastline end inside the box: the shore there may be wrong`);
    if (made.holes) note(a.id, `${made.holes} pond(s) or basin(s) inside the land are drawn as ground`);
    for (const outline of lessTaken(made.outlines, islands.map((i) => i.outline))) {
      islands.push({ name: a.name, outline });
      landArea.push(a.id);
    }
  }
  if (islands.length === before) note(a.id, "no land found: nothing of this area will be built");
}
const onIslands = (p: XZ) => islands.some((i) => inside(p, i.outline));
/** the area whose land this point stands on, or undefined over the water */
const areaAt = (p: XZ): string | undefined => {
  const i = islands.findIndex((isl) => inside(p, isl.outline));
  return i < 0 ? undefined : landArea[i];
};
const areaById = new Map(areas.map((a) => [a.id, a]));
/** is this the land of an area being built now (and not one kept as it was)? */
const fresh = (id: string | undefined): id is string => !!id && !frozen.has(id);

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
/** the buildings whose height no tag gives: the build's own five storeys (the report counts them) */
const guessed = new Set<CityBuilding>();
/** the buildings a visitor would know by name: candidates for a façade of their own (scripts/city/heroes.mjs) */
const landmarks = new Map<number, string>();
for (const e of raw.elements) {
  const t = e.tags ?? {};
  const isPart = !!t["building:part"] && t["building:part"] !== "no";
  if (!t.building && !isPart) continue;
  if (t.building === "no" || t.building === "roof" || t["location"] === "underground") continue;
  const outlines = e.type === "way" && e.geometry ? [ring(e.geometry)] : assemble(e.members ?? []);
  const holes = e.type === "relation" ? assemble(e.members ?? [], "inner") : [];
  for (const outline of outlines) {
    if (outline.length < 3 || Math.abs(area(outline)) < 6) continue;
    if (!fresh(areaAt(centroid(outline)))) continue;
    const levels = num(t["building:levels"]);
    const roofLevels = num(t["roof:levels"]) ?? 0;
    const minLevel = num(t["building:min_level"]) ?? 0;
    let height = num(t.height) ?? (levels !== undefined ? (levels + roofLevels) * STOREY + 1.5 : undefined);
    const kind = t.building === "church" || t.amenity === "place_of_worship" ? "church" : t.building === "palace" || t.historic === "castle" ? "palace" : t["building:part"] === "tower" || t.man_made === "tower" ? "tower" : "house";
    // Gamla Stan's merchant houses are four to six storeys: an untagged house is given five
    const untagged = height === undefined;
    if (height === undefined) height = kind === "church" ? 22 : 5 * STOREY + 1.5;
    if (!isPart && t.name && (t.wikidata || t.wikipedia || t.heritage || t.historic || t.tourism === "attraction" || kind !== "house")) landmarks.set(e.id, t.name);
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
    if (untagged) guessed.add(buildings.at(-1)!);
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
// with them, the buildings of the areas kept as built: all that stands
const stood: CityBuilding[] = (prev?.buildings ?? []).filter((b) => frozen.has(areaAt(centroid(b.outline)) ?? ""));
const standing = [...stood, ...kept];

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
  /** a car road: asphalt and painted lines, road lights, the minimap's road network (`carRoad` below) */
  road?: true;
}

/** The roads OpenStreetMap classes as part of the road network: car roads whatever else is said of them. */
const CLASSIFIED = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link"]);

/**
 * Is this street a car road? The classified roads always. Of the rest, by the area's rule
 * (world/areas.json `roads`):
 * - `tags` (the default): an unclassified or residential street of some width, open to motor
 *   traffic, that is not mapped as setts, cobbles, paving or gravel — as OpenStreetMap has it;
 * - `named`: only the unclassified streets the area lists. Gamla Stan's rule: its lanes are
 *   cobbled whatever their tags say, and four roads along its quays and bridges are not.
 */
function carRoad(t: Record<string, string>, width: number, area: Area | undefined): boolean {
  const kind = t.highway!;
  if (CLASSIFIED.has(kind)) return true;
  if (area?.roads?.rule === "named") return kind === "unclassified" && width >= 5 && !!t.name && (area.roads.names ?? []).includes(t.name);
  if (kind !== "unclassified" && kind !== "residential") return false;
  if (/^(no|private|destination|delivery)$/.test(t.motor_vehicle ?? t.vehicle ?? t.access ?? "")) return false;
  if (/sett|cobble|paving_stones|unhewn|gravel|unpaved|ground|dirt|compacted/.test(t.surface ?? "")) return false;
  return width >= 5;
}

const WIDTH: Record<string, number> = {
  motorway: 9, motorway_link: 6, primary: 11, primary_link: 7,
  trunk: 12, trunk_link: 8, secondary: 10, secondary_link: 7, tertiary: 8, tertiary_link: 6, unclassified: 6, residential: 6,
  service: 4.5, pedestrian: 5, living_street: 5, footway: 3, path: 2.5, cycleway: 2.5, steps: 2.5, road: 6,
};
const streets: CityStreet[] = [];
const streetArea = new Map<number, string>();
const squares: { id: number; name?: string; outline: XZ[] }[] = [];
/** the area most of a street's points stand in */
const homeOf = (pts: XZ[]): string | undefined => {
  const tally = new Map<string, number>();
  for (const p of pts) {
    const id = areaAt(p);
    if (id) tally.set(id, (tally.get(id) ?? 0) + 1);
  }
  return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
};
// the streets and squares of the areas kept as built come first, as they were
for (const st of prev?.streets ?? []) {
  const home = homeOf(st.points);
  if (!home || !frozen.has(home)) continue;
  streets.push(st);
  streetArea.set(st.id, home);
}
for (const sq of prev?.squares ?? []) if (frozen.has(areaAt(centroid(sq.outline)) ?? "")) squares.push(sq);
const haveStreet = new Set(streets.map((s) => s.id));
const haveSquare = new Set(squares.map((s) => s.id));
for (const e of raw.elements) {
  const t = e.tags ?? {};
  if (e.type !== "way" || !e.geometry) continue;
  const closedArea = t.area === "yes" || t["area:highway"] || t.place === "square";
  if (closedArea && (t.highway === "pedestrian" || t["area:highway"] || t.place === "square")) {
    const outline = ring(e.geometry);
    if (fresh(areaAt(centroid(outline))) && !haveSquare.has(e.id)) squares.push({ id: e.id, ...(t.name ? { name: t.name } : {}), outline });
    continue;
  }
  if (!t.highway || !(t.highway in WIDTH) || t.tunnel === "yes" || t.highway === "platform") continue;
  const pts = e.geometry.map(toXZ);
  // a street belongs to the old town when most of it does, or it is a bridge that lands on it
  const on = pts.filter(onIslands).length;
  if (on < pts.length * 0.5 && !(t.bridge && on > 0)) continue;
  const width = num(t.width) ?? WIDTH[t.highway]!;
  // a street is of the area most of it lies in (a bridge, of the shore it lands on); one of an area kept as built is
  // there already, or was left out of it
  const home = homeOf(pts);
  if (!fresh(home) || haveStreet.has(e.id)) continue;
  streetArea.set(e.id, home);
  streets.push({
    id: e.id,
    ...(t.name ? { name: t.name } : {}),
    kind: t.highway,
    points: pts,
    width,
    steps: t.highway === "steps",
    bridge: !!t.bridge && t.bridge !== "no",
    ...(carRoad(t, width, areaById.get(home)) ? { road: true as const } : {}),
  });
}

/* ---- trees ------------------------------------------------------------------- */

// the real trees (natural=tree in the areas' raw data), on the land and not inside a house; nearest the
// middle of the town first, so the lead trees fill the town from its heart outwards
const treesRaw = { elements: raw.elements.filter((e) => e.type === "node" && e.tags?.natural === "tree" && e.lat !== undefined && e.lon !== undefined) as (OsmNode & { id: number; type: string })[] };
type TreeKind = "mapped" | "park" | "quay" | "square" | "open";
const stoodTrees = ((prev?.trees ?? []) as { id: number; at: XZ; kind: TreeKind }[]).filter((t) => frozen.has(areaAt(t.at) ?? ""));
const trees: { id: number; at: XZ; kind: TreeKind }[] = [
  ...stoodTrees,
  ...treesRaw.elements
    .filter((e) => e.type === "node")
    .map((e) => ({ id: e.id, at: toXZ(e), kind: "mapped" as TreeKind }))
    .filter((t) => fresh(areaAt(t.at)) && !kept.some((b) => !b.part && inside(t.at, b.outline)))
    .sort((a, b) => Math.hypot(...a.at) - Math.hypot(...b.at)),
];

/* ---- greenery ---------------------------------------------------------------- */

// The mapped trees are few; the town is planted beyond them, by rule, so it has green as well as
// stone: the parks and lawns OpenStreetMap maps, with trees through them;
// an avenue along every quay; trees ringing the larger squares, in beds; and a tree on a lawn
// wherever the ground is open — clear of houses, streets and the water's edge.
const greens = raw.elements
  .filter((e) => e.type === "way" && e.geometry && (e.tags?.leisure === "park" || e.tags?.leisure === "garden" || e.tags?.landuse === "grass"))
  .map((e) => ({ id: e.id, ...(e.tags?.name ? { name: e.tags.name } : {}), outline: ring(e.geometry!) }))
  .filter((g) => g.outline.length >= 3 && fresh(areaAt(centroid(g.outline))));
const stoodGreens = (prev?.greens ?? []).filter((g) => frozen.has(areaAt(centroid(g.outline)) ?? ""));
/** the land being planted now: not that of the areas kept as built, whose trees stand already */
const newLand = islands.filter((_, i) => fresh(landArea[i]));
const newSquares = squares.filter((q) => !haveSquare.has(q.id));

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
for (const b of standing) if (b.minHeight < 0.5) b.outline.forEach((p, i) => walls.add(p, b.outline[(i + 1) % b.outline.length]!));
const roads = new SegIndex();
for (const st of streets) for (let i = 1; i < st.points.length; i++) roads.add(st.points[i - 1]!, st.points[i]!, st.width / 2);
const shore = new SegIndex();
for (const isl of islands) isl.outline.forEach((p, i) => shore.add(p, isl.outline[(i + 1) % isl.outline.length]!));
const inHouse = (p: XZ) => standing.some((b) => b.minHeight < 0.5 && inside(p, b.outline));
const inSquare = (p: XZ) => squares.some((q) => inside(p, q.outline));

let plantedId = Math.min(0, ...trees.map((t) => t.id)) - 1;
const jitter = (seed: number) => {
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};
const plant = (at: XZ, kind: TreeKind, spacing = 6) => {
  if (!fresh(areaAt(at)) || inHouse(at)) return false;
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
for (const isl of newLand) {
  const o = isl.outline;
  // where a box of the mainland ends, the land's edge is the box's and no shore: no avenue along it
  const box = rectOf(areaById.get(landArea[islands.indexOf(isl)]!)!.bbox);
  const onBox = ([x, z]: XZ) => Math.abs(x - box.x0) < 0.05 || Math.abs(x - box.x1) < 0.05 || Math.abs(z - box.z0) < 0.05 || Math.abs(z - box.z1) < 0.05;
  let carry = 0;
  for (let i = 0; i < o.length; i++) {
    const a = o[i]!;
    const b = o[(i + 1) % o.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.01 || (onBox(a) && onBox(b))) continue;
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
for (const q of newSquares) {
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
  const all = newLand.flatMap((i) => i.outline);
  const xs = all.map((p) => p[0]);
  const zs = all.map((p) => p[1]);
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 11)
    for (let z = Math.min(...zs); z < Math.max(...zs); z += 11) {
      const p: XZ = [x + (jitter(x * 5 + z * 3) - 0.5) * 6, z + (jitter(x * 2 + z * 11) - 0.5) * 6];
      if (!fresh(areaAt(p)) || inSquare(p)) continue;
      if (walls.dist(p) > 5.5 && roads.dist(p) > 2.5 && shore.dist(p) > 3.5) plant(p, "open", 8);
    }
}
// ground under the planted trees: a lawn round the open-ground and park trees, a bed round the others
const beds = [
  ...(prev?.beds ?? []).filter((b) => frozen.has(areaAt(b.at) ?? "")),
  ...trees
    .slice(stoodTrees.length)
    .filter((t) => t.kind !== "mapped" || roads.dist(t.at) > 2)
    .map((t) => ({ at: t.at, r: t.kind === "open" || t.kind === "park" ? 4.5 : 1.4, lawn: t.kind === "open" || t.kind === "park" })),
];

let terrainOut: TerrainGrid | null = null;
const groundOf: Record<string, { nodes: number; pinned: number; top: number }> = {};
/* ---- the ground ------------------------------------------------------------- */

// The ground is worked out from what each area gives of it (world/areas.json `ground`), and everything
// between is filled in as smoothly as it can be — the membrane (Laplace) solution through the heights
// given, softened a little so no street is a crease, the water's edge at the quay's height all round:
//
// - `pins`: heights pinned on the streets and squares OpenStreetMap names (scripts/city/ground/*.json).
//   Gamla Stan's are these: a hill rising from its quays, two or three metres over the water, to
//   Stortorget and Storkyrkan on its crown, fifteen metres up — metres over Saltsjön (≈ RH 2000 zero),
//   estimates to a metre or so, not survey. What that makes of the brinken and the stepped gränder
//   follows from the streets at their two ends, as it does on the ground: Mårten Trotzigs gränd climbs
//   from Västerlånggatan to Prästgatan because they differ.
// - `google`: Google's Elevation API sampled over the area (scripts/city/ground-fetch.mjs writes
//   assets-src/elevation/<id>.json), each sample pinned on the node it falls nearest.
// - `flat`, or nothing: no heights, and the land lies level at the quay.
//
// The quay's own height (`QUAY`) keeps the water's edge where the flat town had it, so the harbour and
// the water are untouched.
//
// Out: `terrain`, a grid of 4 m cells over the islands (engine/city/terrain.ts reads it back, bilinear),
// and every building's `base` — the ground at the lowest corner of its outline, shared by a building
// and the parts stacked on it so a tower stands on its church.
{
  const CELL = 4;
  type Pin = { street: string; h: number | [number, number, number][] } | { square: string; h: number } | { at: XZ; r: number; h: number };
  const PINS: Pin[] = [];
  for (const a of areas) {
    if (a.ground?.source !== "pins" || !a.ground.file) continue;
    const file = resolve(__dirname, a.ground.file);
    if (!existsSync(file)) {
      note(a.id, `its heights (scripts/city/${a.ground.file}) are not there: the land lies flat`);
      continue;
    }
    // the file's `note` entries are its own commentary
    PINS.push(...(JSON.parse(readFileSync(file, "utf8")) as (Pin | { note: string })[]).filter((p): p is Pin => !("note" in p)));
  }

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

  // measured heights, on the nodes no pin has taken: never under the quay (a sample on the shore reads the water)
  for (const a of areas) {
    if (a.ground?.source !== "google") continue;
    const file = resolve(web, `assets-src/elevation/${a.id}.json`);
    if (!existsSync(file)) {
      note(a.id, "its heights have not been fetched (`pnpm city:heights`): the land lies flat");
      continue;
    }
    const { samples } = JSON.parse(readFileSync(file, "utf8")) as { samples: [number, number, number][] };
    const taken = cnt.slice();
    for (const [lat, lon, m] of samples) {
      const [x, z] = toXZ({ lat, lon });
      const i = Math.round((x - x0) / CELL);
      const j = Math.round((z - z0) / CELL);
      if (i < 0 || j < 0 || i >= nx || j >= nz || taken[j * nx + i] || areaAt([x, z]) !== a.id) continue;
      pin(x, z, Math.max(QUAY, m));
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
  // each area's own ground: how much of it was given, and how high it goes
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!land[k]) continue;
      const id = areaAt([x0 + i * CELL, z0 + j * CELL]);
      if (!id) continue;
      const g = (groundOf[id] ??= { nodes: 0, pinned: 0, top: -Infinity });
      g.nodes++;
      if (cnt[k]) g.pinned++;
      g.top = Math.max(g.top, h[k]!);
    }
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
  islands: islands.map((i, k) => ({ ...i, area: landArea[k]! })),
  buildings: standing,
  squares,
  streets,
  trees,
  greens: [...stoodGreens, ...greens],
  beds,
  terrain: terrainOut,
};
const worldJson = JSON.stringify(out);
writeFileSync(resolve(web, "world/gamla-stan.json"), worldJson);
const named = standing.filter((b) => b.name).map((b) => b.name);
console.log(`[city] ${areas.length} area(s): ${areas.map((a) => a.id).join(", ")}`);
console.log(`[city] ${islands.length} islands, ${standing.length} buildings (${standing.filter((b) => b.part).length} parts, ${standing.filter((b) => b.roof).length} skeleton roofs), ${squares.length} squares, ${streets.length} streets (${streets.filter((s) => s.road).length} car roads), ${trees.length} trees (${["mapped", "park", "quay", "square", "open"].map((k) => `${trees.filter((t) => t.kind === k).length} ${k}`).join(", ")}), ${stoodGreens.length + greens.length} greens`);
console.log(`[city] named: ${[...new Set(named)].slice(0, 14).join(", ")}${named.length > 14 ? " …" : ""}`);

/* ---- the report ---------------------------------------------------------------- */

// Can a car get from the first area to each of the others? The streets it can use — every way but the
// footways, paths, cycleways and steps — joined where they share a point; an area is reached when its
// largest piece of that network is the first area's.
const joined = new Map<string, string>();
const find = (k: string): string => {
  let r = k;
  while (joined.get(r) !== r) r = joined.get(r)!;
  for (let c = k; c !== r; ) {
    const n = joined.get(c)!;
    joined.set(c, r);
    c = n;
  }
  return r;
};
const CAR_WAYS = (s: CityStreet) => !s.steps && !/^(footway|path|cycleway)$/.test(s.kind);
for (const s of streets) {
  if (!CAR_WAYS(s)) continue;
  const keys = s.points.map((p) => `${p[0]},${p[1]}`);
  for (const k of keys) if (!joined.has(k)) joined.set(k, k);
  for (let i = 1; i < keys.length; i++) joined.set(find(keys[i]!), find(keys[0]!));
}
const mainPiece = (id: string): string | undefined => {
  const metres = new Map<string, number>();
  for (const s of streets) {
    if (!CAR_WAYS(s) || streetArea.get(s.id) !== id) continue;
    const r = find(`${s.points[0]![0]},${s.points[0]![1]}`);
    let len = 0;
    for (let i = 1; i < s.points.length; i++) len += Math.hypot(s.points[i]![0] - s.points[i - 1]![0], s.points[i]![1] - s.points[i - 1]![1]);
    metres.set(r, (metres.get(r) ?? 0) + len);
  }
  return [...metres].sort((a, b) => b[1] - a[1])[0]?.[0];
};
const first = mainPiece(areas[0]!.id);
const report = {
  built: new Date().toISOString(),
  world: { bytes: worldJson.length, islands: islands.length, buildings: standing.length, streets: streets.length, terrainNodes: terrainOut ? terrainOut.nx * terrainOut.nz : 0,
    // how far the land runs from the origin, m: the engine's close water and its far plane are of a size (engine/render/water.ts, sky.ts)
    reach: Math.round(Math.max(0, ...islands.flatMap((i) => i.outline.map((p) => Math.max(Math.abs(p[0]), Math.abs(p[1])))))),
  },
  areas: areas.map((a) => {
    const mine = standing.filter((b) => areaAt(centroid(b.outline)) === a.id);
    const kept_ = frozen.has(a.id);
    const whole = mine.filter((b) => !b.part);
    const myStreets = streets.filter((s) => streetArea.get(s.id) === a.id);
    const piece = mainPiece(a.id);
    return {
      id: a.id,
      name: a.name,
      land: islands.filter((_, i) => landArea[i] === a.id).length,
      buildings: mine.length,
      keptAsBuilt: kept_,
      // what the raw data alone can say is not known of an area kept as built
      heightsGuessed: kept_ ? null : whole.filter((b) => guessed.has(b)).length,
      wholeBuildings: whole.length,
      streets: myStreets.length,
      carRoads: myStreets.filter((s) => s.road).length,
      bridges: myStreets.filter((s) => s.bridge).length,
      trees: trees.filter((t) => areaAt(t.at) === a.id).length,
      ground: { source: a.ground?.source ?? "flat", ...(groundOf[a.id] ?? { nodes: 0, pinned: 0, top: QUAY }) },
      reachedByRoad: a === areas[0] || (!!piece && !!first && piece === first),
      landmarks: kept_ ? null : whole.filter((b) => landmarks.has(b.id)).map((b) => ({ id: b.id, name: landmarks.get(b.id)! })),
      notes: notes.get(a.id)!,
    };
  }),
};
writeFileSync(resolve(web, "assets-src/osm/build-report.json"), JSON.stringify(report, null, 2));
})();
