import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * A car made here, from numbers: a plain Swedish street car — hatchback,
 * estate or van — of no maker's. It is the parked cars along the kerbs
 * (city/street-furniture.ts, one instanced mesh a shape) and a car of the
 * garage that needs no file (world/cars.json, `"model": "builtin:hatch"`).
 *
 * Built in the shape actors/car.ts asks of any model: metres, Y up, facing
 * +z, the origin mid-car with the wheels' bottoms at -0.63, the wheels in
 * groups named for their axle, the paint, glass, rubber and lamps in
 * materials named for what they are.
 */
export type Shape = "hatch" | "estate" | "van";

interface Body {
  /** along the car: z, how high the body's shoulder is, half its width there */
  hull: [z: number, shoulder: number, half: number, sill: number][];
  /** the cabin: z, its height there, half width at the roof */
  cabin: [z: number, top: number, half: number][];
  pillars: number[];
  wheels: [front: number, rear: number];
  radius: number;
}

const FLOOR = -0.63;
const BODIES: Record<Shape, Body> = {
  hatch: {
    hull: [[-1.98, 0.02, 0.74, -0.2], [-1.93, 0.26, 0.82, -0.36], [-1.5, 0.3, 0.87, -0.4], [0.75, 0.24, 0.88, -0.42], [1.55, 0.13, 0.86, -0.4], [1.98, 0.02, 0.79, -0.34], [2.1, -0.12, 0.66, -0.26]],
    cabin: [[-1.9, 0.27, 0.72], [-1.52, 0.8, 0.58], [-0.6, 0.86, 0.6], [0.1, 0.83, 0.6], [1.02, 0.22, 0.7]],
    pillars: [-1.05, -0.1],
    wheels: [1.3, -1.26],
    radius: 0.32,
  },
  estate: {
    hull: [[-2.3, 0.05, 0.78, -0.2], [-2.25, 0.27, 0.85, -0.36], [-1.7, 0.31, 0.89, -0.4], [0.85, 0.26, 0.91, -0.42], [1.8, 0.15, 0.88, -0.4], [2.28, 0.02, 0.8, -0.34], [2.4, -0.12, 0.66, -0.26]],
    cabin: [[-2.22, 0.29, 0.74], [-1.95, 0.82, 0.6], [-0.7, 0.87, 0.62], [0.12, 0.83, 0.62], [1.08, 0.24, 0.72]],
    pillars: [-1.2, -0.1],
    wheels: [1.46, -1.38],
    radius: 0.335,
  },
  van: {
    hull: [[-2.45, 0.25, 0.9, -0.24], [-2.42, 0.45, 0.94, -0.38], [-1.7, 0.46, 0.95, -0.4], [1.2, 0.4, 0.95, -0.42], [2.0, 0.2, 0.9, -0.38], [2.42, 0.0, 0.82, -0.32], [2.5, -0.14, 0.7, -0.26]],
    cabin: [[-2.44, 1.2, 0.8], [-2.2, 1.32, 0.8], [0.4, 1.32, 0.8], [1.0, 1.24, 0.76], [1.75, 0.36, 0.8]],
    pillars: [0.2],
    wheels: [1.62, -1.5],
    radius: 0.34,
  },
};

type P3 = [number, number, number];

/** triangles with flat normals, for a hard-edged body; or smoothed across a loft */
class Mesh {
  readonly pos: number[] = [];
  tri(a: P3, b: P3, c: P3) {
    this.pos.push(...a, ...b, ...c);
  }
  quad(a: P3, b: P3, c: P3, d: P3) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  /** skin a row of cross-sections (each the same number of points, from the middle of the floor round to the top), mirrored in x */
  loft(sections: P3[][]) {
    for (let i = 1; i < sections.length; i++)
      for (let k = 1; k < sections[i]!.length; k++) {
        const a = sections[i - 1]![k - 1]!, b = sections[i]![k - 1]!, c = sections[i]![k]!, d = sections[i - 1]![k]!;
        this.quad(a, d, c, b);
        const m = (p: P3): P3 => [-p[0], p[1], p[2]];
        this.quad(m(a), m(b), m(c), m(d));
      }
    for (const [s, front] of [[sections[0]!, false], [sections.at(-1)!, true]] as const)
      for (let k = 1; k < s.length; k++) {
        const [a, b] = [s[k - 1]!, s[k]!];
        const m = (p: P3): P3 => [-p[0], p[1], p[2]];
        if (front) this.quad(a, b, m(b), m(a));
        else this.quad(a, m(a), m(b), b);
      }
  }
  geometry(smooth = 0): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.computeVertexNormals();
    if (smooth) crease(g, smooth);
    return g;
  }
}

/** Share the normals of triangles that meet at less than `angle`: a pressed panel's soft curve, a shut line's hard one. */
function crease(g: THREE.BufferGeometry, angle: number) {
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  const at = new Map<string, number[]>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    const l = at.get(k);
    if (l) l.push(i);
    else at.set(k, [i]);
  }
  const face = Array.from({ length: p.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(n as THREE.BufferAttribute, i));
  const cos = Math.cos(angle);
  const v = new THREE.Vector3();
  for (const l of at.values())
    for (const i of l) {
      v.set(0, 0, 0);
      for (const j of l) if (face[i]!.dot(face[j]!) > cos) v.add(face[j]!);
      v.normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => new THREE.BoxGeometry(w, h, d).rotateX(rx).translate(x, y, z).toNonIndexed();
const strip = (g: THREE.BufferGeometry) => {
  for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
  return g.index ? g.toNonIndexed() : g;
};
const join = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map(strip))!;

/** The materials by name, as car.ts knows them (`paint`, `glass`, `rubber`), with the lamps apart by end. */
export type Part = "paint" | "glass-pane" | "plastic" | "rubber" | "silver" | "lights-front" | "lights-rear";

/** The car's still parts and its four wheels, each about its own hub. */
export function carParts(shape: Shape): { body: Record<Exclude<Part, "rubber" | "silver">, THREE.BufferGeometry>; tyre: THREE.BufferGeometry; rim: THREE.BufferGeometry; hubs: { at: P3; front: boolean }[]; radius: number; length: number; halfWidth: number } {
  const b = BODIES[shape];
  const hull = new Mesh();
  const shoulderAt = (z: number) => {
    const h = b.hull;
    let i = 1;
    while (i < h.length - 1 && h[i]![0] < z) i++;
    const t = Math.min(Math.max((z - h[i - 1]![0]) / (h[i]![0] - h[i - 1]![0]), 0), 1);
    return { y: h[i - 1]![1] + (h[i]![1] - h[i - 1]![1]) * t, w: h[i - 1]![2] + (h[i]![2] - h[i - 1]![2]) * t };
  };
  hull.loft(
    b.hull.map(([z, y, w, sill]) => [
      [0, sill, z],
      [w * 0.9, sill, z],
      [w * 0.985, sill + 0.1, z],
      [w, (sill + y) / 2 + 0.02, z],
      [w * 0.985, y - 0.07, z],
      [w * 0.93, y, z],
      [w * 0.45, y + 0.035, z],
      [0, y + 0.045, z],
    ]),
  );
  // the cabin: glass all round, a painted roof on it and painted pillars through it
  const glass = new Mesh();
  const first = b.cabin[0]!;
  const last = b.cabin.at(-1)!;
  glass.loft(
    b.cabin.map(([z, top, half]) => {
      const s = shoulderAt(z);
      const foot = Math.min(s.y, top) - 0.02;
      return [
        [0, foot, z],
        [s.w * 0.9, foot, z],
        [half + (s.w * 0.9 - half) * 0.12, foot + (top - foot) * 0.9, z],
        [half * 0.9, top, z],
        [0, top + 0.015, z],
      ] as P3[];
    }),
  );
  const paint: THREE.BufferGeometry[] = [hull.geometry(0.7)];
  const roof = new Mesh();
  const tops = b.cabin.filter(([, top]) => top > 0.7);
  roof.loft(
    tops.map(([z, top, half]) => [
      [0, top + 0.01, z],
      [half * 0.98, top - 0.03, z],
      [half * 0.93, top + 0.02, z],
      [half * 0.5, top + 0.045, z],
      [0, top + 0.05, z],
    ]),
  );
  paint.push(roof.geometry(0.8));
  const post = (z0: number, y0: number, w0: number, z1: number, y1: number, w1: number, thick: number) => {
    for (const s of [1, -1]) {
      const m = new Mesh();
      const A: P3 = [s * (w0 + 0.012), y0, z0], B: P3 = [s * (w0 + 0.012), y0, z0 + thick], C: P3 = [s * (w1 + 0.012), y1, z1 + thick], D: P3 = [s * (w1 + 0.012), y1, z1];
      if (s > 0) m.quad(A, D, C, B);
      else m.quad(A, B, C, D);
      paint.push(m.geometry());
    }
  };
  const roofFront = tops.at(-1)!;
  const roofRear = tops[0]!;
  post(last[0] - 0.1, shoulderAt(last[0]).y - 0.02, shoulderAt(last[0]).w * 0.9, roofFront[0] - 0.06, roofFront[1] - 0.02, roofFront[2] * 0.97, 0.09);
  post(first[0] + 0.03, shoulderAt(first[0]).y - 0.02, shoulderAt(first[0]).w * 0.9, roofRear[0], roofRear[1] - 0.02, roofRear[2] * 0.97, shape === "van" ? 2.2 : 0.24);
  for (const z of b.pillars) post(z, shoulderAt(z).y - 0.02, shoulderAt(z).w * 0.9, z, 0.8 + (shape === "van" ? 0.46 : 0), 0.62 + (shape === "van" ? 0.18 : 0), 0.07);
  for (const s of [1, -1]) paint.push(box(0.2, 0.13, 0.11, s * (shoulderAt(0.75).w + 0.09), shoulderAt(0.75).y + 0.09, 0.75));

  const front = b.hull.at(-1)!;
  const rear = b.hull[0]!;
  const plastic = [
    box(front[2] * 1.5, 0.13, 0.05, 0, -0.27, front[0] + 0.0),
    box(front[2] * 0.95, 0.09, 0.05, 0, -0.08, front[0] - 0.03),
    box(rear[2] * 1.75, 0.16, 0.06, 0, -0.26, rear[0] + 0.0),
    ...b.wheels.flatMap((z) => [1, -1].map((s) => new THREE.CylinderGeometry(b.radius + 0.07, b.radius + 0.07, 0.05, 20).rotateZ(Math.PI / 2).translate(s * (shoulderAt(z).w - 0.022), FLOOR + b.radius + 0.01, z).toNonIndexed())),
  ];
  const lampF = b.hull.at(-2)!;
  const lampsFront = [1, -1].map((s) => box(0.32, 0.1, 0.2, s * (lampF[2] - 0.2), -0.03, lampF[0] - 0.03, 0.15));
  const lampsRear = [1, -1].map((s) => box(0.13, shape === "van" ? 0.34 : 0.17, 0.07, s * (b.hull[1]![2] - 0.08), 0.13, rear[0] + 0.0));

  const tyre = new THREE.TorusGeometry(b.radius - 0.075, 0.075, 8, 24).rotateY(Math.PI / 2);
  tyre.scale(1.45, 1, 1);
  const rim = join([
    new THREE.CylinderGeometry(b.radius - 0.1, b.radius - 0.1, 0.13, 20).rotateZ(Math.PI / 2),
    ...Array.from({ length: 5 }, (_, i) => box(0.16, (b.radius - 0.1) * 1.96, 0.05, 0, 0, 0, (i * Math.PI) / 5)),
  ]);
  const halfWidth = shoulderAt(0).w;
  const hubs = b.wheels.flatMap((z, a) => [1, -1].map((s) => ({ at: [s * (shoulderAt(z).w - 0.1), FLOOR + b.radius, z] as P3, front: a === 0 })));
  return {
    body: { paint: join(paint), "glass-pane": glass.geometry(0.5), plastic: join(plastic), "lights-front": join(lampsFront), "lights-rear": join(lampsRear) },
    tyre: strip(tyre),
    rim,
    hubs,
    radius: b.radius,
    length: front[0] - rear[0],
    halfWidth,
  };
}

/** The car as a scene for actors/car.ts: `wheels.front`, `wheels.rear`, and its body. */
export function carScene(shape: Shape, colour: string): THREE.Group {
  const c = carParts(shape);
  const std = (name: string, o: THREE.MeshStandardMaterialParameters) => Object.assign(new THREE.MeshStandardMaterial(o), { name });
  const mats = {
    paint: Object.assign(new THREE.MeshPhysicalMaterial({ color: colour, metalness: 0.35, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.06 }), { name: "body-paint" }),
    "glass-pane": std("glass-pane", { color: "#0b0e10", roughness: 0.05, metalness: 0.1 }),
    plastic: std("plastic", { color: "#15171a", roughness: 0.7 }),
    rubber: std("rubber", { color: "#131313", roughness: 0.9 }),
    silver: std("silver", { color: "#a9adb1", roughness: 0.35, metalness: 0.85 }),
    // the names car.ts lights up (LAMP_MATERIALS); which end each is it reads from where it stands
    front: std("lights", { color: "#dfe6ea", roughness: 0.15 }),
    rear: std("lights", { color: "#7a0d0a", roughness: 0.2 }),
  };
  const root = new THREE.Group();
  const add = (g: THREE.BufferGeometry, m: THREE.Material, into: THREE.Object3D, name: string) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.name = name;
    into.add(mesh);
    return mesh;
  };
  add(c.body.paint, mats.paint, root, "body");
  add(c.body["glass-pane"], mats["glass-pane"], root, "panes");
  add(c.body.plastic, mats.plastic, root, "trim");
  add(c.body["lights-front"], mats.front, root, "head");
  add(c.body["lights-rear"], mats.rear, root, "tail");
  for (const [name, front] of [["wheels.front", true], ["wheels.rear", false]] as const) {
    const g = new THREE.Group();
    g.name = name;
    for (const h of c.hubs.filter((q) => q.front === front)) {
      add(c.tyre.clone().translate(...h.at), mats.rubber, g, "tyre");
      add(c.rim.clone().translate(...h.at), mats.silver, g, "rim");
    }
    root.add(g);
  }
  return root;
}

/** The whole car as one geometry with its colours in the vertices, the paint white: an instance's own colour paints it. */
export function carShell(shape: Shape): THREE.BufferGeometry {
  const c = carParts(shape);
  const out: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, col: number) => {
    const k = new THREE.Color(col);
    const n = g.getAttribute("position").count;
    g.setAttribute("color", new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => [k.r, k.g, k.b][i % 3]!), 3));
    out.push(g);
  };
  add(c.body.paint, 0xffffff);
  add(c.body["glass-pane"], 0x0c1013);
  add(c.body.plastic, 0x17191c);
  add(c.body["lights-front"], 0xd5dde2);
  add(c.body["lights-rear"], 0x8a1410);
  for (const h of c.hubs) {
    add(c.tyre.clone().translate(...h.at), 0x161616);
    add(c.rim.clone().translate(...h.at), 0x8d9296);
  }
  return mergeGeometries(out)!;
}

export const CAR_FLOOR = FLOOR;
