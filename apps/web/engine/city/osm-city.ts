import * as THREE from "three";
import type { System } from "../core/system";
import { PLASTER_TINTS } from "../materials/library";
import { CityMaterials, TEX_SCALE, type CityRole } from "./materials";
import { StreetLanterns } from "./lanterns";
import FACADES from "../../public/engine/tex/facades.json";
import { Grove } from "./grove";
import { dressFacades } from "./facade-kit";
import { PIECE, QUAY, setTerrain, type Terrain, type TerrainGrid, type Tread } from "./terrain";
import { HeroFacades } from "./heroes";
import type { RoadsData } from "./road-plan";
import { planMarks, type Marks } from "./road-marks";
import { slab } from "./road-surfaces";
import { ROAD_LIFT, roadPaint } from "./roads";
import { ASPHALT } from "./surface-map";
import { StreetFurniture } from "./street-furniture";
import { WARM, chimney, cornerMean, curvedProfile, depthBehind, dome, dormers, frontRuns, gableFront, pointInPolygon, spire, steppedProfile, type Run, type Slope } from "./roof-kit";

/**
 * Gamla Stan, built from OpenStreetMap (world/gamla-stan.json,
 * scripts/city/osm-build.ts): every building at its real footprint and height,
 * with its roof and colours as mapped, on the real islands, alleys, squares
 * and quays — and nothing else. Photo-scanned CC0 materials, windows drawn by
 * the wall shader (city/materials.ts), everything merged into one mesh per
 * material, so the whole old town is a dozen draw calls and stays crisp from
 * the air down to the cobbles.
 *
 * Space: metres, +x east, -z north, the origin on Stortorget.
 */
type XZ = [number, number];

export interface CityData {
  attribution: string;
  /** the land: closed outlines, each with a quay round it; `area` is the area of world/areas.json it belongs to */
  islands: { name: string; outline: XZ[]; area?: string }[];
  buildings: {
    id: number;
    name?: string;
    outline: XZ[];
    /** courtyards: rings inside the outline that are open to the sky */
    holes?: XZ[][];
    height: number;
    minHeight: number;
    roofHeight: number;
    levels?: number;
    roofShape: string;
    roofColour?: string;
    colour?: string;
    roofMaterial?: string;
    kind: string;
    part: boolean;
    /** the roof's straight skeleton, from the build (scripts/city/osm-build.ts): [x, z, t] and faces */
    roof?: { v: [number, number, number][]; f: number[][] };
    /** the ground it stands on, metres: the lowest corner of its outline, shared with the parts on it (city/terrain.ts) */
    base?: number;
  }[];
  squares: { id: number; name?: string; outline: XZ[] }[];
  streets: { id: number; name?: string; kind: string; points: XZ[]; width: number; steps: boolean; bridge: boolean; road?: boolean }[];
  /** the trees: OpenStreetMap's own first, then those planted by rule (scripts/city/osm-build.ts) */
  trees?: { id: number; at: XZ; kind?: string }[];
  /** parks, gardens and lawns as OpenStreetMap maps them */
  greens?: { id: number; name?: string; outline: XZ[] }[];
  /** the ground under the planted trees: a lawn, or a bed */
  beds?: { at: XZ; r: number; lawn: boolean }[];
  /** the lie of the land: a grid of ground heights over the islands (city/terrain.ts) */
  terrain?: TerrainGrid | null;
  /** how the car roads are planned (city/road-plan.ts `applyRoads`, from world/roads.json) */
  roads?: RoadsData;
}

/**
 * The quay's height over the water — where the flat town once stood. The ground itself rises from it
 * to Stortorget, fifteen metres up: ask `groundAt` (city/terrain.ts) for the height anywhere.
 */
export const GROUND = QUAY;
const WATER_DEPTH = -2;

/** fract(sin(n) * 43758.5453), as the wall shader computes it, so a seed means the same in both */
const hash = (n: number) => {
  const s = Math.sin(n) * 43758.5453;
  return s - Math.floor(s);
};

/** One material's worth of triangles: positions, normals, uvs (texture repeats), colours, and the wall grid's attributes. */
export class Acc {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  meters: number[] = [];
  wall: number[] = [];
  constructor(readonly role: CityRole) {}

  vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, mx = 0, my = 0, wall: [number, number, number] = [0, 0, 0]) {
    const s = TEX_SCALE[this.role];
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.uv.push(u / s, v / s);
    this.col.push(c.r, c.g, c.b);
    this.meters.push(mx, my);
    this.wall.push(...wall);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aMeters", new THREE.Float32BufferAttribute(this.meters, 2));
    g.setAttribute("aWall", new THREE.Float32BufferAttribute(this.wall, 3));
    g.computeBoundingSphere();
    return g;
  }
}

/** The drawn façade pieces, a hand's breadth proud of their walls: position, normal, atlas uv, and whether it is a lit shop. */
class Decals {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  shop: number[] = [];

  /** A piece standing on the ground at `at`, centred on it, facing `n` (its right is then the viewer's right). */
  add(piece: { uv: number[]; metres: number[]; kind: string }, at: THREE.Vector3, n: THREE.Vector3) {
    const t = new THREE.Vector3(n.z, 0, -n.x);
    const [u0, v0, u1, v1] = piece.uv as [number, number, number, number];
    const [w, h] = piece.metres as [number, number];
    const p = (s: number, up: number) => at.clone().addScaledVector(t, s * w / 2).setY(at.y + up).addScaledVector(n, 0.09);
    // bottom-left, bottom-right, top-right, top-left as seen from the street; the atlas's v runs down
    const q = [p(-1, 0), p(1, 0), p(1, h), p(-1, h)];
    const uv = [[u0, v1], [u1, v1], [u1, v0], [u0, v0]];
    const up = [0, 0, 1, 1];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(q[i]!.x, q[i]!.y, q[i]!.z);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push(uv[i]![0]!, uv[i]![1]!);
      // a shop carries 1 + its height fraction (the glow keeps off the step), a portal 0
      this.shop.push(piece.kind === "shop" ? 1 + up[i]! : 0);
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("aShop", new THREE.Float32BufferAttribute(this.shop, 1));
    g.computeBoundingSphere();
    return g;
  }
}

type Piece = { uv: number[]; metres: number[]; kind: string };
const PIECES = Object.values(FACADES.pieces) as Piece[];
const SHOPS = PIECES.filter((p) => p.kind === "shop");
const PORTALS = PIECES.filter((p) => p.kind === "portal");

/**
 * Is this street a car road — asphalt, painted lines, road lights, the minimap's road network?
 * The build says so (`road`, scripts/city/osm-build.ts `carRoad`): from OpenStreetMap's own
 * tags, or by the rule the street's area gives in world/areas.json.
 */
export function isRoad(st: { road?: boolean }): boolean {
  return st.road === true;
}

/** The streets that trade: their houses get shopfronts on the ground floor. */
const SHOP_STREETS = new Set([
  "Västerlånggatan", "Österlånggatan", "Stora Nygatan", "Lilla Nygatan", "Köpmangatan", "Prästgatan", "Svartmangatan",
  "Skomakargatan", "Kindstugatan", "Tyska Brinken", "Köpmanbrinken", "Trångsund", "Storkyrkobrinken", "Järntorgsgatan",
]);
const SHOP_SQUARES = new Set(["Stortorget", "Järntorget", "Kornhamnstorg", "Köpmantorget", "Mälartorget"]);

/** Street and square edges in 16 m cells, to ask what a wall faces. */
class Frontage {
  private readonly cells = new Map<string, { a: XZ; b: XZ; reach: number; shop: boolean }[]>();
  private static key(x: number, z: number) {
    return `${Math.floor(x / 16)},${Math.floor(z / 16)}`;
  }
  add(a: XZ, b: XZ, reach: number, shop: boolean) {
    const seen = new Set<string>();
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 8) + 1;
    for (let i = 0; i <= steps; i++) {
      const x = a[0] + ((b[0] - a[0]) * i) / steps;
      const z = a[1] + ((b[1] - a[1]) * i) / steps;
      for (const dx of [-1, 0, 1])
        for (const dz of [-1, 0, 1]) {
          const k = Frontage.key(x + dx * 16, z + dz * 16);
          if (seen.has(k)) continue;
          seen.add(k);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push({ a, b, reach, shop });
        }
    }
  }
  /** What a point a little in front of a wall looks onto: nothing, a street, or a trading street. */
  at(x: number, z: number): "none" | "street" | "shop" {
    let best: "none" | "street" | "shop" = "none";
    for (const s of this.cells.get(Frontage.key(x, z)) ?? []) {
      const [ax, az] = s.a;
      const dx = s.b[0] - ax;
      const dz = s.b[1] - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      if (Math.hypot(ax + dx * t - x, az + dz * t - z) > s.reach) continue;
      if (s.shop) return "shop";
      best = "street";
    }
    return best;
  }
}

const WHITE = new THREE.Color(1, 1, 1);
/** the lime-wash a moulding is picked out in */
const CREAM = new THREE.Color(0.93, 0.9, 0.82);
const UP = new THREE.Vector3(0, 1, 0);
/** old copper's patina, laid over the copper texture: a spire's and a dome's pale green, the palace's greyer lead-green */
const VERDIGRIS = new THREE.Color(0.52, 0.86, 0.66);
const LEAD_GREEN = new THREE.Color(0.6, 0.72, 0.64);
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const c = new THREE.Vector3();
const d = new THREE.Vector3();
const n = new THREE.Vector3();

function signedArea(poly: XZ[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
}

/** Push a quad a-b-c-d (in order round its edge) with the winding that faces `normal`. */
function quad(acc: Acc, p: THREE.Vector3[], normal: THREE.Vector3, uvs: [number, number][], col: THREE.Color, meters?: [number, number][], wall?: [number, number, number]) {
  const e1 = new THREE.Vector3().subVectors(p[1]!, p[0]!);
  const e2 = new THREE.Vector3().subVectors(p[2]!, p[0]!);
  const flip = new THREE.Vector3().crossVectors(e1, e2).dot(normal) < 0;
  const order = flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
  for (const i of order) acc.vert(p[i]!, normal, uvs[i]![0], uvs[i]![1], col, meters?.[i]?.[0] ?? 0, meters?.[i]?.[1] ?? 0, wall);
}

/** Pull a polygon in by `dist`, each corner along its bisector; null when it folds over itself. */
function inset(poly: XZ[], dist: number): XZ[] | null {
  const ccw = signedArea(poly) > 0;
  const out: XZ[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[(i - 1 + poly.length) % poly.length]!;
    const p1 = poly[i]!;
    const p2 = poly[(i + 1) % poly.length]!;
    // inward normals of the two edges meeting here
    const nrm = (u: XZ, v: XZ): XZ => {
      const dx = v[0] - u[0];
      const dz = v[1] - u[1];
      const l = Math.hypot(dx, dz) || 1;
      return ccw ? [-dz / l, dx / l] : [dz / l, -dx / l];
    };
    const n1 = nrm(p0, p1);
    const n2 = nrm(p1, p2);
    let bx = n1[0] + n2[0];
    let bz = n1[1] + n2[1];
    const bl = Math.hypot(bx, bz) || 1;
    bx /= bl;
    bz /= bl;
    const cos = Math.max(0.3, bx * n1[0] + bz * n1[1]);
    out.push([p1[0] + (bx * dist) / cos, p1[1] + (bz * dist) / cos]);
  }
  const a0 = signedArea(poly);
  const a1 = signedArea(out);
  return Math.sign(a0) === Math.sign(a1) && Math.abs(a1) > Math.abs(a0) * 0.08 ? out : null;
}

function parseColour(s: string | undefined): THREE.Color | null {
  if (!s) return null;
  try {
    const c = new THREE.Color();
    c.setStyle(s.trim().toLowerCase().replace(/_/g, ""), THREE.SRGBColorSpace);
    return c;
  } catch {
    return null;
  }
}

/**
 * A wall's plaster colour: the one OpenStreetMap gives, taken as a painter would
 * mix it for lime plaster — "yellow" is ochre, not a highlighter — or, where none
 * is mapped, one of Gamla Stan's tints (materials/library.ts), picked by the seed.
 */
function plaster(mapped: string | undefined, seed: number): THREE.Color {
  const c = parseColour(mapped);
  if (!c) return new THREE.Color(PLASTER_TINTS[Math.floor(hash(seed) * PLASTER_TINTS.length)]!);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return c.setHSL(hsl.h, Math.min(hsl.s, 0.38), THREE.MathUtils.clamp(hsl.l, 0.42, 0.8));
}

/** Which roof surface a mapped roof colour or material is. */
function roofRole(colour: string | undefined, material: string | undefined, kind: string, shape = "", rise = 0): CityRole {
  const m = (material ?? "").toLowerCase();
  if (m.includes("copper")) return "copper";
  if (m.includes("tile") || m.includes("clay")) return "tile";
  if (m.includes("metal") || m.includes("tin") || m.includes("zinc")) return "metal";
  const c = parseColour(colour);
  if (c) {
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    if (hsl.h > 0.3 && hsl.h < 0.55 && hsl.s > 0.12) return "copper";
    if ((hsl.h < 0.1 || hsl.h > 0.92) && hsl.s > 0.25 && hsl.l > 0.2) return "tile";
    return "metal";
  }
  // a dome, and a spire tall enough to be one, is copper gone to verdigris, as Stockholm's are
  if (/dome|round|onion/.test(shape) || (/pyramidal|cone/.test(shape) && rise >= 6)) return "copper";
  return kind === "church" || kind === "palace" ? "copper" : "metal";
}

/** A house's gable front (city/roof-kit.ts): the front it stands on, stepped or curved, and whether it is on Stortorget. */
interface Gable {
  run: Run | null;
  stepped: boolean;
  square: boolean;
}

/**
 * The roles laid flat just over the ground — setts, lawns, beds — which cast no shadow. Not the asphalt:
 * the road bridges' decks are asphalt, and their shadow on the water is the bridge's.
 */
const FLAT_ROLES = new Set<CityRole>(["cobble", "grass", "bed"]);

export class OsmCity implements System {
  readonly root = new THREE.Group();
  ready = false;
  private readonly materials: CityMaterials;
  /** the lie of the land the city is laid on (city/terrain.ts) */
  readonly terrain: Terrain;

  constructor(
    renderer: THREE.WebGLRenderer,
    readonly data: CityData,
    prepare: (m: THREE.Material) => void = () => {},
    sets: Partial<Record<CityRole, string>> = {},
    detail: { mirror: boolean; furniture: number } = { mirror: false, furniture: 0 },
  ) {
    this.root.name = "gamla-stan";
    this.materials = new CityMaterials(renderer, prepare, sets, detail.mirror);
    this.terrain = setTerrain(data);
    this.build();
    // the famous buildings' own drawn façades over their street walls (city/heroes.ts)
    const heroes = this.heroes.mesh(renderer, prepare);
    if (heroes) this.root.add(heroes);
    // the street lanterns, and the light they throw on every city surface (city/lanterns.ts, lamp-light.ts)
    this.lanterns = new StreetLanterns(data, prepare);
    this.root.add(this.lanterns.mesh);
    // the roads' paint, and what stands along the streets, instanced (city/street-furniture.ts)
    if (data.roads) {
      const marks = (this.marks = planMarks(data, this.terrain.surfaces));
      this.root.add(...roadPaint(this.terrain, marks, this.materials.paint(), this.materials.tracks()));
      if (detail.furniture > 0) {
        this.street = new StreetFurniture(data, this.terrain, marks, prepare, detail.furniture);
        this.root.add(this.street.root);
      }
    }
    this.ready = true;
  }

  private build() {
    const accs = new Map<CityRole, Acc>();
    const acc = (r: CityRole) => {
      let x = accs.get(r);
      if (!x) accs.set(r, (x = new Acc(r)));
      return x;
    };

    const front = new Frontage();
    for (const st of this.data.streets) {
      if (st.bridge) continue;
      const shop = !!st.name && SHOP_STREETS.has(st.name);
      for (let i = 1; i < st.points.length; i++) front.add(st.points[i - 1]!, st.points[i]!, st.width / 2 + 3.5, shop);
    }
    for (const sq of this.data.squares) {
      const shop = !!sq.name && SHOP_SQUARES.has(sq.name);
      for (let i = 0; i < sq.outline.length; i++) front.add(sq.outline[i]!, sq.outline[(i + 1) % sq.outline.length]!, 3, shop);
    }
    const decals = new Decals();
    this.stortorget = this.data.squares.find((s) => s.name === "Stortorget")?.outline ?? null;

    for (const bld of this.data.buildings) {
      // which of the walls' vertices are this building's, so its state can be marked on them (`setCondition`)
      const wr: CityRole = bld.kind === "church" || bld.kind === "tower" ? "brick" : "plaster";
      const from = acc(wr).pos.length / 3;
      this.building(acc, bld, front, decals);
      if (wr === "plaster") this.wallRange.set(bld.id, [from, acc(wr).pos.length / 3]);
    }
    this.ground(acc);
    // a tree stands a little into its ground, so a slope never shows daylight under the trunk
    this.grove = new Grove(this.materials, (this.data.trees ?? []).map((t) => t.at).filter(([x, z]) => !this.data.roads || this.terrain.surfaces.at(x, z) !== ASPHALT), (x, z) => this.terrain.ground(x, z) - 0.05);
    this.root.add(this.grove.root);

    if (decals.pos.length) {
      const mesh = new THREE.Mesh(decals.geometry(), this.materials.facades());
      mesh.name = "gamla-stan:facades";
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }

    for (const [role, x] of accs) {
      if (!x.pos.length) continue;
      const mesh = new THREE.Mesh(x.geometry(), this.materials.get(role));
      mesh.name = `gamla-stan:${role}`;
      // what lies flat on the ground throws no shadow worth a draw in each of four cascades
      mesh.castShadow = !FLAT_ROLES.has(role);
      mesh.receiveShadow = true;
      this.root.add(mesh);
      if (role === "plaster") this.plaster = mesh;
    }
    // the façades' small stone, iron and wood (city/facade-kit.ts): lit and shadowed, but casting no shadow of their own
    for (const [role, x] of this.detail) {
      const mesh = new THREE.Mesh(x.geometry(), this.materials.get(role));
      mesh.name = `gamla-stan:detail-${role}`;
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    if (this.plaster) {
      const g = this.plaster.geometry;
      g.setAttribute("aCond", new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2).setUsage(THREE.DynamicDrawUsage));
    }
  }

  private stortorget: XZ[] | null = null;
  private readonly detail = new Map<CityRole, Acc>();
  private detailOf(role: CityRole) {
    let x = this.detail.get(role);
    if (!x) this.detail.set(role, (x = new Acc(role)));
    return x;
  }
  /** the landmarks' drawn façades: the walls they cover keep none of the city's own dressing */
  private readonly heroes = new HeroFacades();

  /**
   * A house's gable front, if it has one: on Stortorget every narrow house
   * turns a stepped or curved gable to the square (and is painted in the
   * square's warm colours); elsewhere about one tall, narrow, deep gabled
   * house in five whose end faces a street.
   */
  private gableOf(bld: CityData["buildings"][number], poly: XZ[], front: Frontage, top: number, seed: number): Gable | null {
    if (bld.part || bld.holes?.length || bld.minHeight > 0.5 || bld.roofShape === "flat" || top - this.terrain.base(bld) < 8) return null;
    const runs = frontRuns(poly, (x, z) => front.at(x, z) !== "none");
    const sq = this.stortorget;
    const onSquare = runs.filter((r) => !!sq && pointInPolygon((r.a[0] + r.b[0]) / 2 + r.out[0] * 2.5, (r.a[1] + r.b[1]) / 2 + r.out[1] * 2.5, sq));
    const stepped = hash(seed * 8.9) < 0.62;
    if (onSquare.length && bld.height <= 24) {
      const run = onSquare.filter((r) => r.len >= 3 && r.len <= 13).sort((p, q) => q.len - p.len)[0] ?? null;
      return { run, stepped, square: true };
    }
    if (!/gabled|gambrel|saltbox|many/.test(bld.roofShape)) return null;
    if (!((bld.levels ?? 0) >= 3 || top - this.terrain.base(bld) >= 10) || hash(seed * 31.7) >= 0.2) return null;
    const run = runs.filter((r) => r.len >= 3.4 && r.len <= 9 && depthBehind(poly, r) >= r.len * 1.2).sort((p, q) => q.len - p.len)[0];
    return run ? { run, stepped, square: false } : null;
  }

  /** the plaster walls, merged; a house's state is marked on it (`setCondition`) */
  plaster: THREE.Mesh | null = null;
  private readonly wallRange = new Map<number, [number, number]>();

  /**
   * Mark a building's walls with its state (city/wall-shader.ts SURFACE and LIGHTS),
   * or [0, 0] for the city's own. Call `commitConditions` once after a batch.
   */
  setCondition(id: number, surface: number, lights: number) {
    const r = this.wallRange.get(id);
    const attr = this.plaster?.geometry.getAttribute("aCond") as THREE.BufferAttribute | undefined;
    if (!r || !attr) return;
    for (let i = r[0]; i < r[1]; i++) attr.setXY(i, surface, lights);
    this.dirty[0] = Math.min(this.dirty[0], r[0]);
    this.dirty[1] = Math.max(this.dirty[1], r[1]);
  }

  /** the vertices marked since the last commit: only they go to the GPU (a hover marks one house) */
  private readonly dirty: [number, number] = [Infinity, -Infinity];

  commitConditions() {
    const attr = this.plaster?.geometry.getAttribute("aCond") as THREE.BufferAttribute | undefined;
    if (!attr || this.dirty[1] < this.dirty[0]) return;
    attr.addUpdateRange(this.dirty[0] * 2, (this.dirty[1] - this.dirty[0]) * 2);
    attr.needsUpdate = true;
    this.dirty[0] = Infinity;
    this.dirty[1] = -Infinity;
  }

  private building(acc: (r: CityRole) => Acc, bld: CityData["buildings"][number], front: Frontage, decals: Decals) {
    const poly = bld.outline;
    if (poly.length < 3) return;
    const ccw = signedArea(poly) > 0;
    const seed = (bld.id % 100_000) + 0.5;
    // it stands on the lowest point of its outline, its walls running down into the ground where it rises
    const ground = this.terrain.base(bld);
    const at = (x: number, z: number) => this.terrain.ground(x, z);
    const base = ground + bld.minHeight;
    const top = ground + Math.max(bld.minHeight + 3, bld.height - bld.roofHeight);
    const roofTop = ground + bld.height;
    const wallRole: CityRole = bld.kind === "church" || bld.kind === "tower" ? "brick" : "plaster";
    const gable = wallRole === "plaster" ? this.gableOf(bld, poly, front, top, seed) : null;
    const tint = wallRole === "brick" ? WHITE : gable?.square ? WARM[Math.floor(hash(seed * 3.3) * WARM.length)]!.clone() : plaster(bld.colour, seed);
    // the windows' measurements: metres up from the ground floor's floor, the wall's top, the seed
    // the storey height from the mapped floor count: the ground floor is 4 m, the rest share what is left
    const levels = bld.levels ?? 0;
    const storey = levels >= 2 ? THREE.MathUtils.clamp((top - ground - 4) / (levels - 1), 2.7, 4.2) : 3.2;
    // a steeple — a tower part, the drum under a spire — is a plain shaft, not rows of sashes up a church tower
    const steeple = bld.part && bld.height >= 30 && Math.abs(signedArea(poly)) < 320;
    const wallAttr: [number, number, number] = [storey, steeple ? 0 : top - ground, seed];
    const bay = 2.4 + hash(seed) * 0.4;
    const walls = acc(wallRole);
    const stone = acc("stone");
    // the house's best street wall, for its door if it has no shop
    let door: { at: THREE.Vector3; n: THREE.Vector3; len: number } | null = null;
    let shops = 0;

    // walls, edge by edge, round the outline and round every courtyard; each edge's bays are centred on it
    for (const [ring, inward] of [[poly, false] as const, ...(bld.holes ?? []).map((h) => [h, true] as const)]) {
    const ringCcw = signedArea(ring) > 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, z1] = ring[i]!;
      const [x2, z2] = ring[(i + 1) % ring.length]!;
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 0.05) continue;
      n.set(z2 - z1, 0, -(x2 - x1)).normalize();
      // outward: (dz, -dx) for a polygon whose (x, z) area is positive; a courtyard's walls face into it
      if (!ringCcw) n.negate();
      if (inward) n.negate();
      const margin = len >= bay ? (len - Math.floor(len / bay) * bay) / 2 : -100; // too short: no windows
      // the wall's ground floor is its own street's: on a slope the house has a storey more downhill
      const floor = bld.minHeight < 0.5 ? Math.max(ground, Math.min(at(x1, z1), at(x2, z2))) : ground;
      const attr: [number, number, number] = len >= bay && !steeple ? [storey, top - floor, seed] : [storey, 0, seed];
      a.set(x1, base, z1);
      b.set(x2, base, z2);
      c.set(x2, top, z2);
      d.set(x1, top, z1);
      quad(
        walls,
        [a.clone(), b.clone(), c.clone(), d.clone()],
        n.clone(),
        [
          [0, base],
          [len, base],
          [len, top],
          [0, top],
        ],
        tint,
        [
          [-margin, base - floor],
          [len - margin, base - floor],
          [len - margin, top - floor],
          [-margin, top - floor],
        ],
        attr,
      );
      // the ground floor's face to the street: shopfronts on a trading street, else a candidate for the door
      if (!inward && bld.minHeight < 0.5 && top - floor >= 6 && len >= 3.4 && wallRole === "plaster" && !this.heroes.covers(bld.id, i)) {
        const t = new THREE.Vector3(x2 - x1, 0, z2 - z1).normalize();
        const mx = (x1 + x2) / 2 + n.x * 3;
        const mz = (z1 + z2) / 2 + n.z * 3;
        const faces = front.at(mx, mz);
        const fits = Math.floor(len / 5.2);
        if (faces === "shop" && fits >= 1) {
          for (let k = 0; k < fits; k++) {
            const r = hash(seed * 13.1 + i * 7.7 + k * 3.3);
            if (r < 0.3) continue; // not every bay trades
            const s = (len - fits * 5.2) / 2 + 2.6 + k * 5.2;
            const sx = x1 + t.x * s;
            const sz = z1 + t.z * s;
            // on the street where it stands: the lower of its two sides, so it never floats on a slope
            const sy = Math.min(at(sx - t.x * 2.6, sz - t.z * 2.6), at(sx + t.x * 2.6, sz + t.z * 2.6));
            decals.add(SHOPS[Math.floor(r * 1000) % SHOPS.length]!, new THREE.Vector3(sx, sy, sz), n.clone());
            shops++;
          }
        } else if (faces !== "none" && (!door || len > door.len)) {
          const dx = (x1 + x2) / 2;
          const dz = (z1 + z2) / 2;
          door = { at: new THREE.Vector3(dx, Math.min(at(dx - t.x, dz - t.z), at(dx + t.x, dz + t.z)), dz), n: n.clone(), len };
        }
      }
      // a stone plinth, a little proud of the wall, running into the ground
      // (it follows the street along the wall, and reaches down to the house's lowest ground)
      if (bld.minHeight < 0.5) {
        const o = n.clone().multiplyScalar(0.06);
        const y1 = at(x1, z1) + 0.55;
        const y2 = at(x2, z2) + 0.55;
        quad(
          stone,
          [
            new THREE.Vector3(x1 + o.x, ground - 1, z1 + o.z),
            new THREE.Vector3(x2 + o.x, ground - 1, z2 + o.z),
            new THREE.Vector3(x2 + o.x, y2, z2 + o.z),
            new THREE.Vector3(x1 + o.x, y1, z1 + o.z),
          ],
          n.clone(),
          [
            [0, 0],
            [len, 0],
            [len, y2 - ground + 1],
            [0, y1 - ground + 1],
          ],
          WHITE,
        );
      }
    }
    }

    // a cornice under the eaves, and a string course over the ground floor, round the outline
    // only on the walls that face a street or a square: a party wall's moulding would run into the house next door
    const ringCcw = signedArea(poly) > 0;
    const faces = poly.map(([x1, z1], i) => {
      const [x2, z2] = poly[(i + 1) % poly.length]!;
      const l = Math.hypot(x2 - x1, z2 - z1) || 1;
      const s = ringCcw ? 1 : -1;
      // a wall a landmark's drawn façade covers is no street front for the city's own dressing
      const f = front.at((x1 + x2) / 2 + ((z2 - z1) / l) * 3 * s, (z1 + z2) / 2 - ((x2 - x1) / l) * 3 * s);
      return this.heroes.covers(bld.id, i) ? "none" : f;
    });
    const facing = faces.map((f) => f !== "none");
    this.heroes.add(bld.id, poly, base, top);
    if (top - base >= 5) this.moulding(walls, poly, facing, top - 0.5, 0.5, 0.3, tint.clone().lerp(CREAM, 0.45), storey, seed);
    // the string course over the ground floor, where the ground floor is one height all round: on a slope it would cut the windows
    const rise = Math.max(...poly.map(([x, z]) => at(x, z))) - ground;
    if (bld.minHeight < 0.5 && top - ground >= 8 && rise < 1.2) this.moulding(walls, poly, facing, ground + 4.0, 0.2, 0.08, tint.clone().lerp(CREAM, 0.3), storey, seed);

    // quoins, rustication, architraves, balconies, shutters, ironwork on the street fronts (city/facade-kit.ts)
    if (wallRole === "plaster" && !steeple && bld.minHeight < 0.5)
      dressFacades({ plaster: walls, stone: this.detailOf("stone"), metal: this.detailOf("metal"), wood: this.detailOf("wood"), solid: stone }, { poly, faces, ground, top, storey, seed, bay, tint, grand: bld.kind === "palace" || top - ground > 18 });

    if (!shops && door) decals.add(PORTALS[Math.floor(hash(seed * 5.3) * 1000) % PORTALS.length]!, door.at, door.n);

    this.roof(acc, bld, poly, top, roofTop, tint, wallRole, wallAttr, front, gable);
  }

  /**
   * A moulding round a building's outline — a cornice or a string course: a
   * band `h` tall starting at `y`, standing `out` proud of the wall, with a
   * sloped soffit under it and a weathered top, mitred at every corner, on
   * the edges `facing` marks.
   */
  private moulding(acc: Acc, poly: XZ[], facing: boolean[], y: number, h: number, out: number, tint: THREE.Color, storey: number, seed: number) {
    const outer = inset(poly, -out);
    if (!outer) return;
    const plain: [number, number, number] = [storey, 0, seed]; // no windows on a moulding
    const ccw = signedArea(poly) > 0;
    const y1 = y + h * 0.3; // the soffit meets the band
    const y2 = y + h; // the band's top edge
    for (let i = 0; i < poly.length; i++) {
      if (!facing[i]) continue;
      const j = (i + 1) % poly.length;
      const [ax, az] = poly[i]!;
      const [bx, bz] = poly[j]!;
      const [cx, cz] = outer[i]!;
      const [dx, dz] = outer[j]!;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) continue;
      const nn = new THREE.Vector3(bz - az, 0, -(bx - ax)).normalize();
      if (!ccw) nn.negate();
      const uv = (lo: number, hi: number): [number, number][] => [[0, lo], [len, lo], [len, hi], [0, hi]];
      // soffit: from the wall up and out to the band's foot
      quad(acc, [new THREE.Vector3(ax, y, az), new THREE.Vector3(bx, y, bz), new THREE.Vector3(dx, y1, dz), new THREE.Vector3(cx, y1, cz)], nn.clone().multiplyScalar(0.6).setY(-0.8).normalize(), uv(0, out), tint, undefined, plain);
      // band: the upright face
      quad(acc, [new THREE.Vector3(cx, y1, cz), new THREE.Vector3(dx, y1, dz), new THREE.Vector3(dx, y2, dz), new THREE.Vector3(cx, y2, cz)], nn.clone(), uv(y1, y2), tint, undefined, plain);
      // top: back to the wall, falling a little to shed rain
      quad(acc, [new THREE.Vector3(cx, y2, cz), new THREE.Vector3(dx, y2, dz), new THREE.Vector3(bx, y2 + 0.03, bz), new THREE.Vector3(ax, y2 + 0.03, az)], nn.clone().multiplyScalar(0.1).setY(1).normalize(), uv(0, out), tint, undefined, plain);
    }
  }

  /**
   * A roof on its straight skeleton: every vertex rises by its distance in from
   * the eaves, so each face is one plane pitched at the same angle — hips,
   * valleys and ridges fall where they would on a real roof, on any outline.
   * The pitch is what fits the mapped roof height, held between 20° and 55°.
   */
  private skeletonRoof(roof: Acc, sk: NonNullable<CityData["buildings"][number]["roof"]>, top: number, rise: number, rc: THREE.Color): number {
    let maxT = 0;
    for (const v of sk.v) maxT = Math.max(maxT, v[2]);
    if (maxT <= 0) return 0;
    const k = THREE.MathUtils.clamp(rise / maxT, 0.36, 1.43);
    const slope = Math.sqrt(1 + k * k);
    const P = sk.v.map(([x, z, t]) => new THREE.Vector3(x, top + t * k, z));
    const nrm = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    for (const face of sk.f) {
      if (face.length < 3) continue;
      const pts = face.map((i) => P[i]!);
      // Newell's normal, turned to face the sky
      nrm.set(0, 0, 0);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const q = pts[(i + 1) % pts.length]!;
        nrm.x += (p.y - q.y) * (p.z + q.z);
        nrm.y += (p.z - q.z) * (p.x + q.x);
        nrm.z += (p.x - q.x) * (p.y + q.y);
      }
      if (nrm.lengthSq() < 1e-8) continue;
      nrm.normalize();
      if (nrm.y < 0) nrm.negate();
      // the eave: the face's edge on the outline (t = 0); tiles run along it and up the slope
      let base = 0;
      for (let i = 0; i < face.length; i++)
        if (sk.v[face[i]!]![2] < 1e-3 && sk.v[face[(i + 1) % face.length]!]![2] < 1e-3) base = i;
      const A = pts[base]!;
      const B = pts[(base + 1) % pts.length]!;
      const dir = new THREE.Vector2(B.x - A.x, B.z - A.z).normalize();
      const uvOf = (p: THREE.Vector3, t: number): [number, number] => [(p.x - A.x) * dir.x + (p.z - A.z) * dir.y, t * slope];
      const tris = THREE.ShapeUtils.triangulateShape(
        pts.map((p) => new THREE.Vector2(p.x, p.z)),
        [],
      );
      for (const tri of tris) {
        const [i0, i1, i2] = tri as [number, number, number];
        e1.subVectors(pts[i1]!, pts[i0]!);
        e2.subVectors(pts[i2]!, pts[i0]!);
        const order = e1.cross(e2).dot(nrm) < 0 ? [i0, i2, i1] : [i0, i1, i2];
        for (const i of order) {
          const [u, v] = uvOf(pts[i]!, sk.v[face[i]!]![2]);
          roof.vert(pts[i]!, nrm, u, v, rc);
        }
      }
    }
    return k;
  }

  /**
   * What stands on a pitched roof (city/roof-kit.ts): dormers on its street
   * slopes, over a house of three storeys or more; a chimney stack or two on
   * its ridge — never within 2.5 m of the middle of the outline, where a
   * house's own chimney would stand.
   */
  private roofDetail(
    acc: (r: CityRole) => Acc,
    bld: CityData["buildings"][number],
    poly: XZ[],
    top: number,
    slopes: Slope[],
    ridges: [THREE.Vector3, THREE.Vector3][],
    tint: THREE.Color,
    rc: THREE.Color,
    role: CityRole,
    wallRole: CityRole,
    seed: number,
    front: Frontage,
  ) {
    if (wallRole !== "plaster" || bld.part || bld.minHeight > 0.5 || bld.kind !== "house") return;
    const bay = 2.4 + hash(seed) * 0.4;
    const tall = (bld.levels ?? 0) >= 3 || (bld.levels === undefined && top - this.terrain.base(bld) >= 10);
    if (tall && hash(seed * 17.3) < 0.6)
      for (const s of slopes) {
        const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
        if (len < 2.6) continue;
        const mx = (s.a[0] + s.b[0]) / 2 - s.inward[0] * 3;
        const mz = (s.a[1] + s.b[1]) / 2 - s.inward[1] * 3;
        if (front.at(mx, mz) === "none") continue;
        dormers(acc(role), acc(wallRole), s, { rc, tint, seed: seed + len, bay });
      }
    // chimneys: sparse — about half the houses, a long ridge sometimes two
    if (!ridges.length || hash(seed * 23.9) >= 0.55) return;
    const [cx, cz] = cornerMean(poly);
    const total = ridges.reduce((sum, [p, q]) => sum + p.distanceTo(q), 0);
    const count = total > 14 && hash(seed * 29.1) < 0.5 ? 2 : 1;
    const placed: THREE.Vector3[] = [];
    for (let c = 0; c < count * 3 && placed.length < count; c++) {
      const [p, q] = ridges[Math.floor(hash(seed * 5.9 + c * 1.7) * ridges.length)]!;
      const at = p.clone().lerp(q, 0.15 + 0.7 * hash(seed * 6.7 + c * 2.3));
      if (Math.hypot(at.x - cx, at.z - cz) < 2.5 || placed.some((o) => o.distanceTo(at) < 3.5)) continue;
      placed.push(at);
      const l = Math.hypot(q.x - p.x, q.z - p.z);
      const along: [number, number] = l > 0.1 ? [(q.x - p.x) / l, (q.z - p.z) / l] : [1, 0];
      const brick = hash(seed * 9.1 + c) < 0.35;
      chimney(brick ? acc("brick") : acc(wallRole), acc("stone"), [at.x, at.z], along, top, at.y + 0.9 + hash(seed * 3.1 + c) * 0.6, brick ? WHITE : tint.clone().lerp(CREAM, 0.3), seed + c);
    }
  }

  /** A gable front for a house that has one (`gableOf`), on its street front, `h` over its wall top. */
  private gableFront(acc: (r: CityRole) => Acc, run: Run, stepped: boolean, h: number, top: number, tint: THREE.Color, wallRole: CityRole, wallAttr: [number, number, number], steps = THREE.MathUtils.clamp(Math.round(h / 1.1), 3, 6)) {
    const L = run.len;
    const bay = 2.4 + hash(wallAttr[2]) * 0.4;
    const profile = stepped ? steppedProfile(L, h, steps) : curvedProfile(L, h);
    gableFront(acc(wallRole), acc("stone"), {
      a: run.a,
      b: run.b,
      out: run.out,
      y: top,
      // the ground the windows count from: the wall's top less its height (wallAttr)
      ground: top - wallAttr[1],
      profile,
      tint,
      windows: Math.floor(L / bay) === 1 && run.edges.length === 1 ? { storey: wallAttr[0], seed: wallAttr[2], margin: (L - bay) / 2 } : null,
    });
  }

  private roof(
    acc: (r: CityRole) => Acc,
    bld: CityData["buildings"][number],
    poly: XZ[],
    top: number,
    roofTop: number,
    tint: THREE.Color,
    wallRole: CityRole,
    wallAttr: [number, number, number],
    front: Frontage,
    gable: Gable | null,
  ) {
    const rise = roofTop - top;
    const role = roofRole(bld.roofColour, bld.roofMaterial, bld.kind, bld.roofShape, rise);
    const roof = acc(role);
    const mapped = parseColour(bld.roofColour);
    // copper with no colour mapped: gone to verdigris on a spire or a dome, a lead-grey green on the palace's long roofs
    const rc =
      role === "tile" ? WHITE : mapped ? mapped.clone().lerp(WHITE, role === "metal" ? 0.7 : 0.5) : role === "copper" ? (bld.kind === "palace" ? LEAD_GREEN : VERDIGRIS) : WHITE;
    const flat = bld.roofShape === "flat" || rise < 0.4;
    const seed = wallAttr[2];

    // a spire: a pyramid steeper than the skeleton's 55° allows (the churches' needles) goes up to its point
    if (!flat && /pyramidal|cone/.test(bld.roofShape) && !bld.holes?.length) {
      let reach = 0;
      for (const v of bld.roof?.v ?? []) reach = Math.max(reach, v[2]);
      if (!reach) {
        const [cx, cz] = cornerMean(poly);
        reach = Math.min(...poly.map(([x, z]) => Math.hypot(x - cx, z - cz)));
      }
      if (rise / Math.max(reach, 0.1) > 1.43) {
        spire(roof, poly, top, roofTop, rc, roof);
        return;
      }
    }
    // a dome as a dome
    if (!flat && /dome|round|onion/.test(bld.roofShape) && !bld.holes?.length) {
      dome(roof, poly, top, rise, rc);
      return;
    }
    // a gable front on anything but a simple four-cornered gabled house (which takes it as its gable end, below)
    const fourGable = poly.length === 4 && /gabled|gambrel|saltbox|many/.test(bld.roofShape);
    const gableRun = gable?.run ?? null;
    if (gableRun && !(fourGable && !flat && gableRun.edges.length === 1)) this.gableFront(acc, gableRun, gable!.stepped, THREE.MathUtils.clamp(gableRun.len * 0.85, 2.6, 7), top, tint, wallRole, wallAttr);

    const cap = (ring: XZ[], y: number) => {
      const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      for (const t of tris)
        for (const i of [t[0]!, t[2]!, t[1]!]) {
          const [x, z] = ring[i]!;
          roof.vert(a.set(x, y, z), UP, x, z, rc);
        }
    };

    if (!flat && bld.roof && !fourGable) {
      const sk = bld.roof;
      const k = this.skeletonRoof(roof, sk, top, rise, rc);
      if (!k) return;
      // each face's eave (its edge on the outline), for the dormers; the ridge, for the chimneys
      const n0 = poly.length;
      let maxT = 0;
      for (const v of sk.v) maxT = Math.max(maxT, v[2]);
      const slopes: Slope[] = [];
      const ridges: [THREE.Vector3, THREE.Vector3][] = [];
      const P = (i: number) => new THREE.Vector3(sk.v[i]![0], top + sk.v[i]![2] * k, sk.v[i]![1]);
      for (const face of sk.f) {
        for (let i = 0; i < face.length; i++) {
          const p = face[i]!;
          const q = face[(i + 1) % face.length]!;
          if (p < q && sk.v[p]![2] >= maxT * 0.9 && sk.v[q]![2] >= maxT * 0.9) ridges.push([P(p), P(q)]);
          if (sk.v[p]![2] > 1e-3 || sk.v[q]![2] > 1e-3 || p >= n0 || q >= n0) continue;
          // the outline edge this face rises from; none under a gable front
          const edge = (p + 1) % n0 === q ? p : (q + 1) % n0 === p ? q : -1;
          if (edge < 0 || gableRun?.edges.includes(edge)) continue;
          const A: XZ = [sk.v[p]![0], sk.v[p]![1]];
          const B: XZ = [sk.v[q]![0], sk.v[q]![1]];
          const len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
          const outline = face.map((j): XZ => [sk.v[j]![0], sk.v[j]![1]]);
          const [mx, mz] = cornerMean(outline);
          let inward: XZ = [-(B[1] - A[1]) / len, (B[0] - A[0]) / len];
          if ((mx - A[0]) * inward[0] + (mz - A[1]) * inward[1] < 0) inward = [-inward[0], -inward[1]];
          slopes.push({ a: A, b: B, inward, k, top, outline });
        }
      }
      if (!ridges.length) {
        const i = sk.v.findIndex((v) => v[2] >= maxT);
        if (i >= 0) ridges.push([P(i), P(i)]);
      }
      this.roofDetail(acc, bld, poly, top, slopes, ridges, tint, rc, role, wallRole, seed, front);
      return;
    }

    if (bld.holes?.length) {
      // a building round a courtyard (the palace): a low roof behind a parapet, the courtyard open
      const contour = poly.map(([x, z]) => new THREE.Vector2(x, z));
      const holes = bld.holes.map((h) => h.map(([x, z]) => new THREE.Vector2(x, z)));
      const all = [...poly, ...bld.holes.flat()];
      for (const t of THREE.ShapeUtils.triangulateShape(contour, holes))
        for (const i of [t[0]!, t[2]!, t[1]!]) {
          const [x, z] = all[i]!;
          roof.vert(a.set(x, top + 0.9, z), UP, x, z, rc);
        }
      return;
    }
    if (flat) {
      cap(poly, top);
      return;
    }

    // a simple house on four corners takes a true gable: the ridge runs along its longer side
    if (poly.length === 4 && /gabled|gambrel|saltbox|many/.test(bld.roofShape)) {
      const e = [0, 1, 2, 3].map((i) => Math.hypot(poly[(i + 1) % 4]![0] - poly[i]![0], poly[(i + 1) % 4]![1] - poly[i]![1]));
      const s = e[0]! + e[2]! < e[1]! + e[3]! ? 0 : 1; // edges s and s+2 are the short (gable) ends
      const mid = (i: number): XZ => [(poly[i]![0] + poly[(i + 1) % 4]![0]) / 2, (poly[i]![1] + poly[(i + 1) % 4]![1]) / 2];
      const r1 = mid(s);
      const r2 = mid(s + 2);
      const R1 = new THREE.Vector3(r1[0], roofTop, r1[1]);
      const R2 = new THREE.Vector3(r2[0], roofTop, r2[1]);
      const P = poly.map(([x, z]) => new THREE.Vector3(x, top, z));
      const ridgeLen = Math.hypot(r2[0] - r1[0], r2[1] - r1[1]);
      const slopes: Slope[] = [];
      // two slopes: from the long edges s+1 and s+3 up to the ridge
      for (const [i, j, r0, r1v] of [
        [(s + 1) % 4, (s + 2) % 4, R1, R2],
        [(s + 3) % 4, s % 4, R2, R1],
      ] as [number, number, THREE.Vector3, THREE.Vector3][]) {
        const A = P[i]!;
        const B = P[j]!;
        const nn = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(r0, A)).normalize();
        if (nn.y < 0) nn.negate();
        const slope = Math.hypot(rise, e[(s + 1) % 4]! / 2 || 1);
        quad(
          roof,
          [A, B, r1v.clone(), r0.clone()],
          nn,
          [
            [0, 0],
            [ridgeLen, 0],
            [ridgeLen, slope],
            [0, slope],
          ],
          rc,
        );
        // the slope as the dormers see it: its eave, and how far in the ridge is
        const len = Math.hypot(B.x - A.x, B.z - A.z) || 1;
        let inward: XZ = [-(B.z - A.z) / len, (B.x - A.x) / len];
        const reach = (r0.x - A.x) * inward[0] + (r0.z - A.z) * inward[1];
        if (reach < 0) inward = [-inward[0], -inward[1]];
        if (Math.abs(reach) > 0.5)
          slopes.push({ a: [A.x, A.z], b: [B.x, B.z], inward, k: rise / Math.abs(reach), top, outline: [A, B, r1v, r0].map((v): XZ => [v.x, v.z]) });
      }
      // the gable ends, in the wall's own material, with their windows (attic) — or a stepped or curved gable to the street
      const walls = acc(wallRole);
      for (const [i, r] of [
        [s, R1],
        [(s + 2) % 4, R2],
      ] as [number, THREE.Vector3][]) {
        if (gableRun && gableRun.edges.length === 1 && gableRun.edges[0] === i) {
          const steps = THREE.MathUtils.clamp(Math.round(rise / 1.0), 3, 6);
          this.gableFront(acc, gableRun, gable!.stepped, gable!.stepped ? (rise * (steps + 1)) / steps + 0.35 : rise * 1.25 + 0.4, top, tint, wallRole, wallAttr, steps);
          continue;
        }
        const A = P[i]!;
        const B = P[(i + 1) % 4]!;
        const gn = new THREE.Vector3().subVectors(B, A).cross(UP).normalize();
        const cen = new THREE.Vector3(poly.reduce((s2, p) => s2 + p[0], 0) / 4, top, poly.reduce((s2, p) => s2 + p[1], 0) / 4);
        if (gn.dot(new THREE.Vector3().subVectors(A, cen)) < 0) gn.negate();
        const len = A.distanceTo(B);
        const tri = [A, B, r];
        const uvs: [number, number][] = [
          [0, top],
          [len, top],
          [len / 2, roofTop],
        ];
        const e1 = new THREE.Vector3().subVectors(tri[1]!, tri[0]!);
        const e2 = new THREE.Vector3().subVectors(tri[2]!, tri[0]!);
        const order = new THREE.Vector3().crossVectors(e1, e2).dot(gn) < 0 ? [0, 2, 1] : [0, 1, 2];
        for (const k of order) walls.vert(tri[k]!, gn, uvs[k]![0], uvs[k]![1], tint, 0, 0, [0, 0, wallAttr[2]]);
      }
      this.roofDetail(acc, bld, poly, top, slopes, [[R1, R2]], tint, rc, role, wallRole, seed, front);
      return;
    }

    // otherwise a hipped roof that follows the outline: in, and up, to a flat or a point
    const run = Math.min(rise / Math.tan((48 * Math.PI) / 180), 6);
    const inner = inset(poly, run);
    const P = poly.map(([x, z]) => new THREE.Vector3(x, top, z));
    if (!inner) {
      // too small to inset: a pyramid to the middle
      const cx = poly.reduce((s2, p) => s2 + p[0], 0) / poly.length;
      const cz = poly.reduce((s2, p) => s2 + p[1], 0) / poly.length;
      const apex = new THREE.Vector3(cx, roofTop, cz);
      for (let i = 0; i < P.length; i++) {
        const A = P[i]!;
        const B = P[(i + 1) % P.length]!;
        const nn = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(apex, A)).normalize();
        if (nn.y < 0) nn.negate();
        const len = A.distanceTo(B);
        const tri = [A, B, apex];
        const e1 = new THREE.Vector3().subVectors(tri[1]!, tri[0]!);
        const e2 = new THREE.Vector3().subVectors(tri[2]!, tri[0]!);
        const order = new THREE.Vector3().crossVectors(e1, e2).dot(nn) < 0 ? [0, 2, 1] : [0, 1, 2];
        const uvs: [number, number][] = [
          [0, 0],
          [len, 0],
          [len / 2, rise + run],
        ];
        for (const k of order) roof.vert(tri[k]!, nn, uvs[k]![0], uvs[k]![1], rc);
      }
      return;
    }
    const I = inner.map(([x, z]) => new THREE.Vector3(x, roofTop, z));
    for (let i = 0; i < P.length; i++) {
      const A = P[i]!;
      const B = P[(i + 1) % P.length]!;
      const C = I[(i + 1) % I.length]!;
      const D = I[i]!;
      const nn = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(D, A)).normalize();
      if (nn.y < 0) nn.negate();
      const len = A.distanceTo(B);
      const slope = Math.hypot(rise, run);
      quad(
        roof,
        [A, B, C, D],
        nn,
        [
          [0, 0],
          [len, 0],
          [len, slope],
          [0, slope],
        ],
        rc,
      );
    }
    cap(inner, roofTop);
  }

  /**
   * The islands' ground, their quay walls into the water, and the streets, squares and steps on them —
   * all of it laid on the lie of the land (city/terrain.ts): the ground cut on its grid and lifted to its
   * height, every street cut into short pieces that follow it, the bridges' decks running from the ground
   * at one end to the ground at the other, the flights of steps as steps.
   */
  private ground(acc: (r: CityRole) => Acc) {
    const T = this.terrain;
    const cobble = acc("cobble");
    const stone = acc("stone");
    const quay = acc("quay");
    /** the ground's own normal at (x, z): up, tipped down its slope */
    const slope = (x: number, z: number) => new THREE.Vector3(T.ground(x - 1, z) - T.ground(x + 1, z), 2, T.ground(x, z - 1) - T.ground(x, z + 1)).normalize();
    /** a ring laid on the ground, `lift` over it, facing up */
    const lay = (into: Acc, ring: XZ[] | { verts: XZ[]; tris: number[] }, lift: number | ((x: number, z: number) => number), col: THREE.Color) => {
      const { verts, tris } = Array.isArray(ring) ? T.drape(ring) : ring;
      const P = verts.map(([x, z]) => new THREE.Vector3(x, T.ground(x, z) + (typeof lift === "number" ? lift : lift(x, z)), z));
      const N = verts.map(([x, z]) => slope(x, z));
      // drape winds counter-clockwise in (x, z), which faces down: each triangle taken the other way round
      for (let k = 0; k < tris.length; k += 3)
        for (const i of [tris[k]!, tris[k + 2]!, tris[k + 1]!]) into.vert(P[i]!, N[i]!, P[i]!.x, P[i]!.z, col);
    };

    // the open ground between the streets — yards, quays, the plots behind — is laid in stone slabs;
    // the streets are cobbles, so the plan reads from the air
    const earth = new THREE.Color(0.78, 0.77, 0.74);
    for (const isl of this.data.islands) {
      lay(stone, isl.outline, 0, earth);
      // the quay: a stone wall round the island, from the ground's edge down into the water
      const ring = T.drape(isl.outline).ring;
      const ccw = signedArea(ring) > 0;
      let along = 0;
      for (let i = 0; i < ring.length; i++) {
        const [x1, z1] = ring[i]!;
        const [x2, z2] = ring[(i + 1) % ring.length]!;
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 1e-4) continue;
        const y1 = T.ground(x1, z1);
        const y2 = T.ground(x2, z2);
        n.set(z2 - z1, 0, -(x2 - x1)).normalize();
        if (!ccw) n.negate();
        // v runs down the wall, as the picture does (KTX2 is not flipped): the iron stains hang from the top
        quad(
          quay,
          [new THREE.Vector3(x1, WATER_DEPTH, z1), new THREE.Vector3(x2, WATER_DEPTH, z2), new THREE.Vector3(x2, y2, z2), new THREE.Vector3(x1, y1, z1)],
          n.clone(),
          [
            [along, -WATER_DEPTH],
            [along + len, -WATER_DEPTH],
            [along + len, -y2],
            [along, -y1],
          ],
          WHITE,
        );
        along += len;
      }
    }
    // the green: parks and lawns just over the ground; round each planted tree a lawn or a bed
    const grass = acc("grass");
    const bed = acc("bed");
    const green = new THREE.Color(1, 1, 1);
    for (const g of this.data.greens ?? []) lay(grass, g.outline, 0.05, green);
    for (const p of this.data.beds ?? []) {
      const into = p.lawn ? grass : bed;
      const lift = p.lawn ? 0.05 : 0.08;
      const sides = p.lawn ? 18 : 10;
      const up = slope(p.at[0], p.at[1]);
      for (let k = 0; k < sides; k++) {
        const a0 = (k / sides) * Math.PI * 2;
        const a1 = ((k + 1) / sides) * Math.PI * 2;
        // a lawn is ragged at its edge, a bed is round
        const r0 = p.r * (p.lawn ? 0.85 + 0.3 * hash(p.at[0] * 3 + k) : 1);
        const r1 = p.r * (p.lawn ? 0.85 + 0.3 * hash(p.at[0] * 3 + ((k + 1) % sides)) : 1);
        const pts: [number, number][] = [p.at, [p.at[0] + Math.cos(a1) * r1, p.at[1] + Math.sin(a1) * r1], [p.at[0] + Math.cos(a0) * r0, p.at[1] + Math.sin(a0) * r0]];
        for (const [x, z] of pts) into.vert(a.set(x, T.ground(x, z) + lift, z), up, x, z, green);
      }
    }
    // squares, then streets: cobbles laid just over the ground
    const paving = new THREE.Color(1, 1, 1);
    for (const sq of this.data.squares) lay(cobble, sq.outline, 0.04, paving);
    // the roads a car belongs on (trunk and tertiary — Centralbron, Skeppsbron, Slottskajen, Norrbro …)
    // are asphalt with painted lines, laid a little over the cobbles so their junctions stay clean
    const asphalt = acc("asphalt");
    const roads = this.data.roads;
    const walks = new Set(roads?.walks);
    if (roads) this.roadSurfaces(roads, lay, asphalt, stone);
    for (const st of this.data.streets) {
      const road = isRoad(st);
      // a planned road over land is part of the joined carriageway, and its pavements of the raised ones
      if (roads && !st.bridge && (road || walks.has(st.id))) continue;
      const into = road ? asphalt : cobble;
      const lift = road ? ROAD_LIFT : 0.06;
      const w = st.width / 2;
      const pts = st.points;
      const flights = st.steps && !st.bridge ? T.stairs(st) : null;
      const decks = st.bridge ? T.deckPieces(st) : null;
      let along = 0;
      for (let i = 1; i < pts.length; i++) {
        const [x1, z1] = pts[i - 1]!;
        const [x2, z2] = pts[i]!;
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.01) continue;
        const flight = flights?.[i - 1];
        if (flight) {
          this.flight(stone, flight);
          along += len;
          continue;
        }
        const ux = (x2 - x1) / len;
        const uz = (z2 - z1) / len;
        const px = -uz * w;
        const pz = ux * w;
        const count = decks ? 0 : Math.max(1, Math.ceil(len / PIECE));
        // a bridge's pieces come ready cut, with their deck heights; a street's are cut here and follow the ground
        // (a bridge's piece over land is laid on the ground like a street's: NaN heights)
        const pieces: [number, number, number, number][] = [];
        if (decks) for (const [pa, pb, ya, yb, land] of decks[i - 1]!) pieces.push([(pa[0] - x1) * ux + (pa[1] - z1) * uz, (pb[0] - x1) * ux + (pb[1] - z1) * uz, land ? NaN : ya, land ? NaN : yb]);
        else for (let k = 0; k < count; k++) pieces.push([(len * k) / count, (len * (k + 1)) / count, NaN, NaN]);
        pieces.forEach(([s0, s1, ya, yb], k) => {
          const deck = !Number.isNaN(ya);
          if (roads && road && !deck) return;
          // square ends overlap the next segment a little, so bends have no gaps
          const e0 = k === 0 ? s0 - 0.3 : s0;
          const e1 = k === pieces.length - 1 ? s1 + 0.3 : s1;
          const X = (s: number, side: number) => x1 + ux * s + px * side;
          const Z = (s: number, side: number) => z1 + uz * s + pz * side;
          const Y = (s: number, side: number) => (deck ? ya + ((yb - ya) * (Math.min(Math.max(s, s0), s1) - s0)) / (s1 - s0 || 1) : T.ground(X(s, side), Z(s, side))) + lift;
          const corner = (s: number, side: number) => new THREE.Vector3(X(s, side), Y(s, side), Z(s, side));
          const mid = (s0 + s1) / 2;
          const up = deck ? new THREE.Vector3(-ux * ((yb - ya) / (s1 - s0 || 1)), 1, -uz * ((yb - ya) / (s1 - s0 || 1))).normalize() : slope(X(mid, 0), Z(mid, 0));
          quad(
            into,
            [corner(e0, 1), corner(e1, 1), corner(e1, -1), corner(e0, -1)],
            up,
            [
              [X(e0, 1), Z(e0, 1)],
              [X(e1, 1), Z(e1, 1)],
              [X(e1, -1), Z(e1, -1)],
              [X(e0, -1), Z(e0, -1)],
            ],
            paving,
            // the road's own frame for its markings: metres along it, metres across from its centre
            road
              ? [
                  [along + e0, w],
                  [along + e1, w],
                  [along + e1, -w],
                  [along + e0, -w],
                ]
              : undefined,
            road ? [w, 0, 0] : undefined,
          );
          // the deck has an edge: its stone face, seen from the water and the next bridge
          if (deck)
            for (const side of [1, -1]) {
              const p0 = corner(s0, side);
              const p1 = corner(s1, side);
              const low = (p: THREE.Vector3) => p.clone().setY(p.y - 0.95);
              quad(stone, [low(p0), low(p1), p1, p0], new THREE.Vector3(px, 0, pz).multiplyScalar(side).normalize(), [[s0, 0], [s1, 0], [s1, 0.95], [s0, 0.95]], WHITE);
            }
        });
        along += len;
      }
    }
  }

  /** The planned roads over land: the joined carriageways, and the raised pavements with their granite kerbs. */
  private roadSurfaces(roads: RoadsData, lay: (into: Acc, s: { verts: XZ[]; tris: number[] }, lift: number | ((x: number, z: number) => number), col: THREE.Color) => void, asphalt: Acc, stone: Acc) {
    const T = this.terrain;
    const S = T.surfaces;
    for (const p of roads.road) lay(asphalt, slab(T, p), ROAD_LIFT, WHITE);
    const paving = new THREE.Color(0.9, 0.91, 0.94);
    const granite = new THREE.Color(1.22, 1.2, 1.18);
    const top = (x: number, z: number) => ROAD_LIFT + S.rise(x, z);
    for (const p of roads.walk) {
      const s = slab(T, p);
      lay(stone, s, top, paving);
      s.rings.forEach((ring, r) => {
        // outward: away from the paving
        const sg = (signedArea(ring) > 0 ? 1 : -1) * (r === 0 ? 1 : -1);
        let along = 0;
        for (let i = 0; i < ring.length; i++) {
          const [x1, z1] = ring[i]!;
          const [x2, z2] = ring[(i + 1) % ring.length]!;
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 1e-3) continue;
          const nx = ((z2 - z1) / len) * sg;
          const nz = (-(x2 - x1) / len) * sg;
          const mx = (x1 + x2) / 2;
          const mz = (z1 + z2) / 2;
          const y1 = T.ground(x1, z1);
          const y2 = T.ground(x2, z2);
          const h1 = top(x1, z1);
          const h2 = top(x2, z2);
          const out = new THREE.Vector3(nx, 0, nz);
          quad(stone, [new THREE.Vector3(x1, y1 - 0.02, z1), new THREE.Vector3(x2, y2 - 0.02, z2), new THREE.Vector3(x2, y2 + h2, z2), new THREE.Vector3(x1, y1 + h1, z1)], out, [[along, 0], [along + len, 0], [along + len, h2], [along, h1]], granite);
          // the kerbstone's own top, where the road is beside it
          if (S.at(mx + nx * 0.45, mz + nz * 0.45) === ASPHALT) {
            const W = 0.24;
            const o = (x: number, z: number, w: number, h: number) => new THREE.Vector3(x - nx * w, T.ground(x, z) + h + 0.006, z - nz * w);
            quad(stone, [o(x1, z1, 0, h1), o(x2, z2, 0, h2), o(x2, z2, W, h2), o(x1, z1, W, h1)], UP, [[along, 0], [along + len, 0], [along + len, W], [along, W]], granite);
          }
          along += len;
        }
      });
    }
  }

  /** the roads' paint and posts, as planned (city/road-marks.ts) */
  marks: Marks | null = null;
  /** what stands along the streets, instanced */
  street: StreetFurniture | null = null;

  /** A flight of steps: its treads, and a riser wherever one tread (or the ground at its foot) steps up to the next. */
  private flight(into: Acc, treads: Tread[]) {
    const T = this.terrain;
    const col = WHITE;
    for (let k = 0; k < treads.length; k++) {
      const t = treads[k]!;
      const dx = t.b[0] - t.a[0];
      const dz = t.b[1] - t.a[1];
      const len = Math.hypot(dx, dz) || 1;
      const px = (-dz / len) * t.half;
      const pz = (dx / len) * t.half;
      const P = (p: XZ, side: number, y: number) => new THREE.Vector3(p[0] + px * side, y, p[1] + pz * side);
      quad(into, [P(t.a, 1, t.y), P(t.b, 1, t.y), P(t.b, -1, t.y), P(t.a, -1, t.y)], UP, [
        [t.a[0] + px, t.a[1] + pz],
        [t.b[0] + px, t.b[1] + pz],
        [t.b[0] - px, t.b[1] - pz],
        [t.a[0] - px, t.a[1] - pz],
      ], col);
      // the risers at either end: up from whatever is lower there — the tread before or after, or the ground
      for (const [end, other, sign] of [
        [t.a, k > 0 ? treads[k - 1]!.y : T.ground(t.a[0], t.a[1]), -1],
        [t.b, k < treads.length - 1 ? treads[k + 1]!.y : T.ground(t.b[0], t.b[1]), 1],
      ] as [XZ, number, number][]) {
        // a riser belongs to the higher of the two treads it parts, so each is drawn once
        if (other >= t.y - 0.01) continue;
        const face = new THREE.Vector3((dx / len) * sign, 0, (dz / len) * sign);
        quad(into, [P(end, 1, other - 0.05), P(end, -1, other - 0.05), P(end, -1, t.y), P(end, 1, t.y)], face, [
          [0, 0],
          [t.half * 2, 0],
          [t.half * 2, t.y - other + 0.05],
          [0, t.y - other + 0.05],
        ], col);
      }
    }
  }

  /** the camera the trees measure their distance from; set by the engine */
  camera: THREE.Camera | null = null;
  private grove: Grove | null = null;
  private lanterns: StreetLanterns | null = null;

  /**
   * What stands in the street to be walked round or driven into: the trees'
   * trunks and the lantern posts, where they are drawn (physics/furniture.ts).
   */
  furniture(): { x: number; z: number; y: number; r: number; h: number }[] {
    const trunks = (this.grove?.trunks ?? []).map((t) => ({ ...t, y: this.terrain.ground(t.x, t.z), h: 3 }));
    return [...trunks, ...(this.lanterns?.posts ?? []), ...(this.street?.posts ?? [])];
  }

  update() {
    if (this.camera) {
      this.grove?.update(this.camera);
      this.street?.update(this.camera);
    }
  }

  dispose() {
    this.root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    this.street?.dispose();
    this.materials.dispose();
    this.heroes.dispose();
  }
}
