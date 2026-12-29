import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CAR_FLOOR, carParts, carShell, type Shape } from "../actors/car-model";
import { world } from "../render/uniforms";
import type { CityData } from "./osm-city";
import type { Marks, SignFace } from "./road-marks";
import { railings } from "./road-surfaces";
import { ROAD_LIFT } from "./roads";
import { ASPHALT, PAVEMENT } from "./surface-map";
import type { Terrain } from "./terrain";
import type { XZ } from "./road-plan";

/**
 * What stands along the streets, procedurally built and instanced: signals,
 * signs, bus stops, benches, litter bins, cycle stands, bollards, the bridges'
 * railings, gullies and manholes, and the cars parked in the mapped bays.
 *
 * Every kind is one small geometry made here and one `InstancedMesh`: a draw
 * a kind, however many there are. Where they stand is OpenStreetMap's word
 * (world/roads.json) or follows from the roads' plan (city/road-marks.ts);
 * what varies — a car's colour and shape, a bin's turn — is drawn from the
 * place itself, so everyone in the room sees the same street.
 *
 * Only what is near enough to be seen is in the draw: as the camera moves the
 * instances within `range` are packed to the front of the buffer and the count
 * set to them (`Field`). What can be knocked about (bins, parked cars) is
 * handed to the physics as `movables`, which moves the instances back.
 */
type RGB = [number, number, number];

const hash = (a: number, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** One geometry out of coloured boxes and tubes; `lens` marks a signal's lamp (1 red, 2 amber, 3 green). */
class Kit {
  private readonly parts: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, col: RGB, lens = 0) {
    const f = g.index ? g.toNonIndexed() : g;
    f.deleteAttribute("uv");
    const n = f.getAttribute("position").count;
    f.setAttribute("color", new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => col[i % 3]!), 3));
    f.setAttribute("aLens", new THREE.Float32BufferAttribute(new Float32Array(n).fill(lens), 1));
    this.parts.push(f);
    return this;
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, col: RGB) {
    return this.add(new THREE.BoxGeometry(w, h, d).translate(x, y, z), col);
  }
  tube(r: number, h: number, x: number, y: number, z: number, col: RGB, sides = 8, r2 = r) {
    return this.add(new THREE.CylinderGeometry(r2, r, h, sides).translate(x, y + h / 2, z), col);
  }
  build() {
    return mergeGeometries(this.parts)!;
  }
}

const IRON: RGB = [0.02, 0.022, 0.024];
const STEEL: RGB = [0.32, 0.33, 0.34];
const GREEN: RGB = [0.02, 0.05, 0.035];
const TIMBER: RGB = [0.2, 0.11, 0.05];

const signal = () => {
  const k = new Kit().tube(0.055, 3.3, 0, 0, 0, STEEL).tube(0.09, 0.25, 0, 0, 0, STEEL);
  // the head faces the driver it holds: towards -z when the traffic goes +z
  k.box(0.3, 0.92, 0.2, 0, 2.86, -0.1, IRON).box(0.44, 1.06, 0.02, 0, 2.86, 0.0, IRON);
  [3.14, 2.86, 2.58].forEach((y, i) => {
    k.add(new THREE.CylinderGeometry(0.1, 0.1, 0.02, 16).rotateX(Math.PI / 2).translate(0, y, -0.21), [0.05, 0.05, 0.05], i + 1);
    k.add(new THREE.CylinderGeometry(0.115, 0.115, 0.14, 12, 1, true, Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(0, y, -0.27), IRON);
  });
  return k.build();
};
const signPost = () => new Kit().tube(0.03, 2.9, 0, 0, 0, STEEL).build();
const bench = () => {
  const k = new Kit();
  for (const x of [-0.8, 0.8]) k.box(0.05, 0.44, 0.42, x, 0.22, 0, GREEN).box(0.05, 0.5, 0.05, x, 0.66, -0.2, GREEN);
  for (const z of [-0.14, 0.02, 0.18]) k.box(1.9, 0.04, 0.12, 0, 0.45, z, TIMBER);
  for (const y of [0.64, 0.82]) k.box(1.9, 0.12, 0.035, 0, y, -0.2, TIMBER);
  return k.build();
};
const bin = () => new Kit().tube(0.23, 0.78, 0, 0, 0, GREEN, 14, 0.25).tube(0.27, 0.05, 0, 0.78, 0, IRON, 14).tube(0.2, 0.02, 0, 0.83, 0, IRON, 14, 0.12).build();
const rack = () => new Kit().add(new THREE.TorusGeometry(0.36, 0.024, 6, 14, Math.PI).translate(0, 0.45, 0), STEEL).tube(0.024, 0.46, -0.36, 0, 0, STEEL, 6).tube(0.024, 0.46, 0.36, 0, 0, STEEL, 6).build();
const bollard = () => new Kit().tube(0.075, 0.85, 0, 0, 0, IRON, 10, 0.06).add(new THREE.SphereGeometry(0.085, 10, 8).translate(0, 0.9, 0), IRON).build();
/** a metre of iron railing along z, stretched to its panel's length */
const railing = () => {
  const k = new Kit().box(0.07, 0.06, 1.0, 0, 1.06, 0, IRON).box(0.04, 0.04, 1.0, 0, 0.14, 0, IRON).box(0.07, 1.1, 0.045, 0, 0.55, -0.48, IRON);
  for (let i = 1; i < 12; i++) k.box(0.018, 0.9, 0.009, 0, 0.6, -0.5 + i / 12, IRON);
  return k.build();
};
const manhole = () => new Kit().add(new THREE.CylinderGeometry(0.33, 0.33, 0.012, 20), [0.045, 0.044, 0.043]).add(new THREE.CylinderGeometry(0.26, 0.26, 0.016, 20), [0.07, 0.068, 0.066]).build();
const gully = () => {
  const k = new Kit().box(0.42, 0.01, 0.42, 0, 0, 0, [0.05, 0.05, 0.05]);
  for (let i = 0; i < 6; i++) k.box(0.36, 0.012, 0.026, 0, 0.002, -0.15 + i * 0.06, [0.006, 0.006, 0.006]);
  return k.build();
};

/* ---- the signs' faces ------------------------------------------------------- */

const FACES: SignFace[] = ["30", "40", "50", "60", "70", "crossing", "giveway", "stop", "bus"];
const COLS = 4;

/** Drawn, not photographed: yellow ground and red ring, as Swedish signs are; one canvas for all of them. */
function signAtlas(): THREE.CanvasTexture {
  const S = 128;
  const cv = document.createElement("canvas");
  cv.width = cv.height = S * COLS;
  const c = cv.getContext("2d")!;
  const YELLOW = "#ffcd00", RED = "#c8102e", BLUE = "#0057a8";
  c.textAlign = "center";
  c.textBaseline = "middle";
  FACES.forEach((f, i) => {
    c.save();
    c.translate((i % COLS) * S + S / 2, Math.floor(i / COLS) * S + S / 2);
    const tri = (r: number, up: boolean, fill: string) => {
      c.fillStyle = fill;
      c.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + (up ? -Math.PI / 2 : Math.PI / 2);
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r + (up ? 8 : -8));
      }
      c.closePath();
      c.fill();
    };
    if (/^\d+$/.test(f)) {
      c.fillStyle = RED;
      c.beginPath();
      c.arc(0, 0, 60, 0, 7);
      c.fill();
      c.fillStyle = YELLOW;
      c.beginPath();
      c.arc(0, 0, 46, 0, 7);
      c.fill();
      c.fillStyle = "#111";
      c.font = "bold 58px Arial, sans-serif";
      c.fillText(f, 0, 4);
    } else if (f === "giveway") {
      tri(64, false, RED);
      tri(42, false, YELLOW);
    } else if (f === "stop") {
      c.fillStyle = RED;
      c.beginPath();
      for (let k = 0; k < 8; k++) c.lineTo(Math.cos(((k + 0.5) / 8) * Math.PI * 2) * 62, Math.sin(((k + 0.5) / 8) * Math.PI * 2) * 62);
      c.closePath();
      c.fill();
      c.fillStyle = "#fff";
      c.font = "bold 38px Arial, sans-serif";
      c.fillText("STOP", 0, 3);
    } else {
      c.fillStyle = BLUE;
      c.fillRect(-60, -60, 120, 120);
      if (f === "crossing") {
        tri(56, true, "#fff");
        c.strokeStyle = c.fillStyle = "#111";
        c.lineWidth = 7;
        c.lineCap = "round";
        c.beginPath();
        c.arc(2, -20, 6, 0, 7);
        c.fill();
        c.beginPath();
        c.moveTo(1, -10); c.lineTo(-1, 8); c.lineTo(-11, 26);
        c.moveTo(-1, 8); c.lineTo(9, 26);
        c.moveTo(-10, 4); c.lineTo(1, -6); c.lineTo(11, 4);
        c.stroke();
        c.lineWidth = 3;
        for (const x of [-24, -12, 0, 12, 24]) c.strokeRect(x - 1.5, 31, 3, 2);
      } else {
        c.fillStyle = "#fff";
        c.font = "bold 34px Arial, sans-serif";
        c.fillText("BUSS", 0, 34);
        c.fillRect(-40, -38, 80, 48);
        c.fillStyle = BLUE;
        for (const x of [-34, -9, 16]) c.fillRect(x, -30, 18, 16);
        c.fillStyle = "#fff";
        for (const x of [-22, 22]) {
          c.beginPath();
          c.arc(x, 11, 8, 0, 7);
          c.fill();
        }
      }
    }
    c.restore();
  });
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/* ---- instances ---------------------------------------------------------------- */

interface Item {
  m: THREE.Matrix4;
  x: number;
  z: number;
  color?: THREE.Color;
  /** a signal's place in its junction's cycle, or a sign's face */
  tag?: number;
}

/** One kind of thing: all its instances, and those near enough packed to the front of the buffer. */
class Field {
  readonly mesh: THREE.InstancedMesh;
  private readonly tags: THREE.InstancedBufferAttribute;
  dirty = true;

  constructor(
    name: string,
    g: THREE.BufferGeometry,
    mat: THREE.Material,
    readonly items: Item[],
    private readonly range: number,
    casts: boolean,
  ) {
    this.mesh = new THREE.InstancedMesh(g, mat, Math.max(1, items.length));
    this.mesh.name = `street:${name}`;
    this.mesh.count = 0;
    this.mesh.castShadow = casts;
    this.mesh.receiveShadow = true;
    // culled by distance, here; the buffer's own bounds would have to follow every repack
    this.mesh.frustumCulled = false;
    this.tags = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, items.length)), 1);
    g.setAttribute("aTag", this.tags);
    if (items.some((i) => i.color)) this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(items.length * 3).fill(1), 3);
  }

  pack(x: number, z: number, height: number) {
    this.dirty = false;
    // from the air things are smaller but nothing hides them: the same distance, slanted
    const r2 = this.range * this.range - height * height;
    let n = 0;
    for (const i of this.items) {
      if ((i.x - x) ** 2 + (i.z - z) ** 2 > r2) continue;
      this.mesh.setMatrixAt(n, i.m);
      this.tags.setX(n, i.tag ?? 0);
      if (i.color) this.mesh.setColorAt(n, i.color);
      n++;
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tags.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** Something the physics may move (physics/props.ts): a box or an upright cylinder, and how to put it where it went. */
export interface Movable {
  kind: "car" | "bin";
  x: number;
  y: number;
  z: number;
  heading: number;
  half: [number, number, number];
  mass: number;
  /** `p` is the body's middle */
  place(p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number; w: number }): void;
}

/** The colours cars in a Swedish street are: greys, black and white, a few blue and red. */
const PAINTS = ["#d8dadb", "#26282b", "#0e0f11", "#8b9095", "#5b6167", "#f0f0ee", "#1d2f49", "#6d1717", "#39434a", "#2c4a3b"];
const SHAPES: Shape[] = ["hatch", "estate", "hatch", "estate", "van"];

export class StreetFurniture {
  readonly root = new THREE.Group();
  /** The seats use the exact positions and orientations of the drawn benches. */
  readonly benches: { x: number; z: number; facing: number }[] = [];
  /** what stands fast, for the physics */
  readonly posts: { x: number; z: number; y: number; r: number; h: number }[] = [];
  readonly movables: Movable[] = [];
  private readonly fields: Field[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly last = new THREE.Vector3(1e9, 0, 0);

  constructor(data: CityData, T: Terrain, marks: Marks, prepare: (m: THREE.Material) => void, range: number) {
    this.root.name = "street-furniture";
    const kit = this.kitMaterial(prepare);
    const S = T.surfaces;
    const top = (x: number, z: number) => T.at(x, z) + (S.at(x, z) === ASPHALT || S.at(x, z) === PAVEMENT ? ROAD_LIFT : 0.05);
    const up = new THREE.Vector3(0, 1, 0);
    const put = (x: number, y: number, z: number, heading: number, scale = 1): THREE.Matrix4 => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, heading), new THREE.Vector3(scale, scale, scale));
    const field = (name: string, g: THREE.BufferGeometry, mat: THREE.Material, items: Item[], far: number, casts = true) => {
      const f = new Field(name, g, mat, items, far, casts);
      this.fields.push(f);
      this.root.add(f.mesh);
      return f;
    };
    const nodes = data.roads?.nodes ?? [];

    // signals and signs
    const heads: Item[] = [];
    const posts: Item[] = [];
    const plates: Item[] = [];
    for (const p of marks.poles) {
      const [x, z] = p.at;
      const y = top(x, z);
      const m = put(x, y, z, p.heading);
      if (p.k === "signal") heads.push({ m, x, z, tag: p.phase });
      else {
        posts.push({ m, x, z });
        plates.push({ m, x, z, tag: FACES.indexOf(p.face) });
      }
      this.posts.push({ x, z, y, r: 0.07, h: 3 });
    }
    field("signals", signal(), kit, heads, range * 1.5);
    field("sign-posts", signPost(), kit, posts, range);
    field("signs", new THREE.PlaneGeometry(0.62, 0.62).rotateY(Math.PI).translate(0, 2.55, -0.04), this.signMaterial(prepare), plates, range * 1.2, false);

    // benches look onto the nearest street; bins, racks and bollards stand as they are mapped
    const benches: Item[] = [];
    const racks: Item[] = [];
    const bollards: Item[] = [];
    const bins: { at: XZ; turn: number }[] = [];
    for (const n of nodes) {
      const [x, z] = n.at;
      if (n.k === "bench") {
        const h = facing(data, x, z);
        const y = top(x, z);
        this.benches.push({ x, z, facing: h });
        benches.push({ m: put(x, y, z, h), x, z });
        for (const s of [-0.55, 0.55]) this.posts.push({ x: x + Math.cos(h) * s, z: z - Math.sin(h) * s, y, r: 0.3, h: 0.5 });
      } else if (n.k === "bikes") {
        const h = facing(data, x, z);
        for (let i = 0; i < 4; i++) {
          const o = (i - 1.5) * 0.8;
          const px = x + Math.cos(h) * o;
          const pz = z - Math.sin(h) * o;
          if (S.at(px, pz) !== ASPHALT) racks.push({ m: put(px, top(px, pz), pz, h + Math.PI / 2), x: px, z: pz });
        }
      } else if (n.k === "bollard") {
        const y = top(x, z);
        bollards.push({ m: put(x, y, z, 0), x, z });
        this.posts.push({ x, z, y, r: 0.09, h: 0.95 });
      } else if (n.k === "bin") bins.push({ at: n.at, turn: hash(x, z) * 6.28 });
    }
    field("benches", bench(), kit, benches, range * 0.7);
    field("racks", rack(), kit, racks, range * 0.5);
    field("bollards", bollard(), kit, bollards, range * 0.6);
    const binField = field("bins", bin(), kit, bins.map(({ at: [x, z], turn }) => ({ m: put(x, top(x, z), z, turn), x, z })), range * 0.6);
    bins.forEach(({ at: [x, z], turn }, i) => {
      const y = T.at(x, z);
      this.movables.push({ kind: "bin", x, y: y + 0.425, z, heading: turn, half: [0.26, 0.425, 0.26], mass: 22, place: this.mover(binField, i, 0.425 - (top(x, z) - y)) });
    });

    // in the road's surface: too flat to throw a shadow
    field("manholes", manhole(), kit, marks.manholes.map(([x, z]) => ({ m: lie(T, x, z, hash(x, z) * 6.28), x, z })), range * 0.5, false);
    field("gullies", gully(), kit, marks.drains.map(([x, z]) => ({ m: lie(T, x, z, 0), x, z })), range * 0.4, false);

    // the bridges' railings: a panel stretched along each piece of deck, sheared to its slope
    const panels: Item[] = railings(T).map((r) => {
      const len = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]);
      const ux = (r.b[0] - r.a[0]) / len;
      const uz = (r.b[1] - r.a[1]) / len;
      const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(uz, 0, -ux), up, new THREE.Vector3(ux * len, r.yb - r.ya, uz * len));
      const x = (r.a[0] + r.b[0]) / 2;
      const z = (r.a[1] + r.b[1]) / 2;
      m.setPosition(x, (r.ya + r.yb) / 2 + ROAD_LIFT, z);
      return { m, x, z };
    });
    field("railings", railing(), kit, panels, range * 1.8);

    // parked cars, in two bays of three, each its place's own shape and colour
    const paint = this.paintMaterial(prepare);
    const byShape = new Map<Shape, { item: Item; heading: number }[]>();
    for (const b of marks.bays) {
      const [x, z] = b.at;
      if (hash(x, z) > 0.68) continue;
      const shape = SHAPES[Math.floor(hash(z, x) * SHAPES.length)]!;
      const h = b.heading + (hash(x + 1, z) - 0.5) * 0.05;
      const item: Item = { m: put(x, T.road(x, z) + ROAD_LIFT - CAR_FLOOR, z, h), x, z, color: new THREE.Color(PAINTS[Math.floor(hash(x, z + 3) * PAINTS.length)]!) };
      const l = byShape.get(shape);
      if (l) l.push({ item, heading: h });
      else byShape.set(shape, [{ item, heading: h }]);
    }
    for (const [shape, list] of byShape) {
      const f = field(`parked-${shape}`, carShell(shape), paint, list.map((l) => l.item), range * 1.6);
      const c = carParts(shape);
      const hy = shape === "van" ? 0.88 : 0.68;
      list.forEach(({ item, heading }, i) => {
        this.movables.push({ kind: "car", x: item.x, y: T.road(item.x, item.z) + hy + 0.02, z: item.z, heading, half: [c.halfWidth, hy, c.length / 2], mass: shape === "van" ? 1900 : 1350, place: this.mover(f, i, hy + CAR_FLOOR - ROAD_LIFT + 0.02) });
      });
    }
  }

  /** put instance `i` where its body is: the geometry's origin is `drop` under the body's middle */
  private mover(f: Field, i: number, drop: number): Movable["place"] {
    const o = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    return (p, r) => {
      q.set(r.x, r.y, r.z, r.w);
      o.set(0, -drop, 0).applyQuaternion(q);
      const it = f.items[i]!;
      o.x += p.x;
      o.y += p.y;
      o.z += p.z;
      it.m.compose(o, q, one);
      it.x = o.x;
      it.z = o.z;
      f.dirty = true;
    };
  }

  /** iron, wood and lenses: colours in the vertices, the lit lamp burning by the clock everyone shares */
  private kitMaterial(prepare: (m: THREE.Material) => void) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
    m.name = "street-kit";
    m.customProgramCacheKey = () => "street-kit";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = world.uTime;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aLens;\nattribute float aTag;\nvarying float vLens;\nvarying float vPhase;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLens = aLens;\nvPhase = aTag;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying float vLens;\nvarying float vPhase;")
        .replace(
          "#include <emissivemap_fragment>",
          /* glsl */ `#include <emissivemap_fragment>
          if (vLens > 0.5) {
            // a minute's cycle, the crossing street half of it behind: green, amber, red, and red with amber before green
            float c = fract(uTime / 60.0 + vPhase) * 60.0;
            float red = step(27.0, c), amber = step(24.0, c) * (1.0 - step(27.0, c)) + step(58.5, c), green = 1.0 - step(24.0, c);
            float on = vLens < 1.5 ? red : vLens < 2.5 ? amber : green;
            vec3 col = vLens < 1.5 ? vec3(1.0, 0.05, 0.02) : vLens < 2.5 ? vec3(1.0, 0.45, 0.02) : vec3(0.02, 0.9, 0.35);
            totalEmissiveRadiance += col * (on * 7.0 + 0.012);
          }`,
        );
    };
    prepare(m);
    this.mats.push(m);
    return m;
  }

  private signMaterial(prepare: (m: THREE.Material) => void) {
    // the plate gives a little of the headlights back, so it can be read at night
    const map = signAtlas();
    const m = new THREE.MeshStandardMaterial({ map, roughness: 0.45, alphaTest: 0.5, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.06 });
    m.name = "street-signs";
    m.customProgramCacheKey = () => "street-signs";
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aTag;")
        .replace("#include <uv_vertex>", `#include <uv_vertex>\n{ vec2 cell = vec2(mod(aTag, ${COLS}.0), ${COLS - 1}.0 - floor(aTag / ${COLS}.0)); vMapUv = (uv + cell) / ${COLS}.0; vEmissiveMapUv = vMapUv; }`);
      // the back of a sign is bare metal
      shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\nif (!gl_FrontFacing) { diffuseColor.rgb = vec3(0.32); totalEmissiveRadiance = vec3(0.0); }");
    };
    prepare(m);
    this.mats.push(m);
    return m;
  }

  private paintMaterial(prepare: (m: THREE.Material) => void) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.25, envMapIntensity: 1.3 });
    m.name = "street-cars";
    m.customProgramCacheKey = () => "street-cars";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowC = world.uSnow;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vUpN;").replace("#include <project_vertex>", "#include <project_vertex>\nvUpN = mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uSnowC;\nvarying vec3 vUpN;")
        // left out in the snow, a parked car wears it
        .replace("#include <lights_physical_fragment>", "{ float s = uSnowC * smoothstep(0.55, 0.85, normalize(vUpN).y); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.85, 0.9), s); roughnessFactor = mix(roughnessFactor, 0.8, s); metalnessFactor *= 1.0 - s; }\n#include <lights_physical_fragment>");
    };
    prepare(m);
    this.mats.push(m);
    return m;
  }

  /** how many instances are in the frame, of how many there are */
  get counts(): Record<string, [number, number]> {
    return Object.fromEntries(this.fields.map((f) => [f.mesh.name.slice(7), [f.mesh.count, f.items.length]]));
  }

  update(camera: THREE.Camera) {
    const p = camera.position;
    const moved = this.last.distanceToSquared(p) > 36;
    if (moved) this.last.copy(p);
    for (const f of this.fields) if (moved || f.dirty) f.pack(p.x, p.z, p.y);
  }

  dispose() {
    for (const f of this.fields) {
      f.mesh.geometry.dispose();
      f.mesh.dispose();
    }
    for (const m of this.mats) {
      (m as THREE.MeshStandardMaterial).map?.dispose();
      m.dispose();
    }
  }
}

/** flat on the road at (x, z), tipped with its slope */
function lie(T: Terrain, x: number, z: number, turn: number): THREE.Matrix4 {
  const n = new THREE.Vector3(T.road(x - 0.5, z) - T.road(x + 0.5, z), 1, T.road(x, z - 0.5) - T.road(x, z + 0.5)).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn));
  return new THREE.Matrix4().compose(new THREE.Vector3(x, T.road(x, z) + ROAD_LIFT + 0.004, z), q, new THREE.Vector3(1, 1, 1));
}

/** the heading from (x, z) to the nearest street: what a bench looks at */
function facing(data: CityData, x: number, z: number): number {
  let best = Infinity;
  let h = 0;
  for (const st of data.streets)
    for (let i = 1; i < st.points.length; i++) {
      const [ax, az] = st.points[i - 1]!;
      const dx = st.points[i]![0] - ax;
      const dz = st.points[i]![1] - az;
      const t = Math.min(Math.max(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0), 1);
      const ox = ax + dx * t - x;
      const oz = az + dz * t - z;
      const d = Math.hypot(ox, oz);
      if (d < best && d > 0.4) {
        best = d;
        h = Math.atan2(ox, oz);
      }
    }
  return h;
}
