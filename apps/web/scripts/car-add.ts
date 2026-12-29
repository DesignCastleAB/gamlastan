/**
 * `pnpm car:add` — put a car in the garage (world/cars.json), once it has been checked.
 *
 *   pnpm --filter web car:add -- --file ~/volvo.glb --name "Volvo 240" --credit "Volvo 240 by …, CC BY 4.0" \
 *       --licence "CC BY 4.0" --mass 1300 --torque 190 --drive rwd --topSpeed 120
 *   pnpm --filter web car:add -- --file ~/volvo.glb --inspect      # what is in the file: its nodes, materials, size
 *   pnpm --filter web car:add -- --remove volvo-240
 *
 *   --file <x.glb>        the model: a binary glTF, its textures inside it
 *   --name, --licence     needed. --credit needed too, for a model that is someone else's
 *   --mass --torque --redline --topSpeed --grip --final   the data sheet (kg, Nm, rpm, km/h, 1 = ordinary tyres)
 *   --drive awd|fwd|rwd   --gears 3.7,2.0,1.4,1.0,0.8     --paint "#7a1f1c"
 *   --front a,b --rear c,d   the nodes that hold the wheels, unless they are named wheels.front and wheels.rear
 *   --paintMaterial a  --lampMaterials b,c  --tyreMaterials d   the materials' names, unless paint, lights, rubber
 *   --turn <deg>  --scale <k>   to make it face +z, in metres
 *
 * It says what is wrong rather than guessing: a car without wheels to find, or
 * the size of a house, is not added.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import * as THREE from "three";
import { checkCar, type CarSpec, type Garage } from "../engine/actors/garage";

const web = resolve(__dirname, "..");
const file = resolve(web, "world/cars.json");
const garage = JSON.parse(readFileSync(file, "utf8")) as Garage;
const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--") ? argv[i + 1] : undefined;
};
const num = (k: string, or: number) => (opt(k) === undefined ? or : Number(opt(k)));
const list = (k: string) => opt(k)?.split(",").map((s) => s.trim()).filter(Boolean);
const stop = (lines: string[]): never => {
  console.error("\nThe car was not added:\n" + lines.map((l) => `  ✗ ${l}`).join("\n") + "\n");
  process.exit(2);
};
const save = () => writeFileSync(file, JSON.stringify(garage, null, 2) + "\n");

interface Gltf {
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { primitives: { attributes: Record<string, number>; material?: number }[] }[];
  accessors?: { min?: number[]; max?: number[]; componentType: number; normalized?: boolean; count: number }[];
  materials?: { name?: string }[];
  images?: { uri?: string }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
}

/** The glTF's JSON out of a .glb, and each named node's bounds in the model's own frame. */
function readGlb(path: string) {
  const b = readFileSync(path);
  if (b.length < 20 || b.readUInt32LE(0) !== 0x46546c67) return stop([`${basename(path)} is not a binary glTF (.glb)`]);
  const g = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString("utf8")) as Gltf;
  const boxes = new Map<string, THREE.Box3>();
  const whole = new THREE.Box3();
  const visit = (i: number, up: THREE.Matrix4): THREE.Box3 => {
    const n = g.nodes![i]!;
    const own = n.matrix
      ? new THREE.Matrix4().fromArray(n.matrix)
      : new THREE.Matrix4().compose(new THREE.Vector3(...((n.translation ?? [0, 0, 0]) as [number, number, number])), new THREE.Quaternion(...((n.rotation ?? [0, 0, 0, 1]) as [number, number, number, number])), new THREE.Vector3(...((n.scale ?? [1, 1, 1]) as [number, number, number])));
    const m = up.clone().multiply(own);
    const box = new THREE.Box3();
    if (n.mesh !== undefined)
      for (const p of g.meshes![n.mesh]!.primitives) {
        const a = g.accessors![p.attributes.POSITION!]!;
        if (!a.min || !a.max) continue;
        // quantised positions are stored as integers standing for -1..1
        const k = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] ?? 1 : 1;
        box.union(new THREE.Box3(new THREE.Vector3(...(a.min as [number, number, number])).divideScalar(k), new THREE.Vector3(...(a.max as [number, number, number])).divideScalar(k)).applyMatrix4(m));
      }
    for (const c of n.children ?? []) box.union(visit(c, m));
    if (n.name) boxes.set(n.name, (boxes.get(n.name) ?? new THREE.Box3()).union(box));
    return box;
  };
  for (const r of g.scenes?.[g.scene ?? 0]?.nodes ?? []) whole.union(visit(r, new THREE.Matrix4()));
  return { g, boxes, whole, bytes: b.length };
}

const removing = opt("remove");
if (removing) {
  const c = garage.cars.find((q) => q.id === removing);
  if (!c) stop([`there is no "${removing}" (there: ${garage.cars.map((q) => q.id).join(", ")})`]);
  if (garage.default === removing) stop([`${removing} is the one people start with: set another as "default" in world/cars.json first`]);
  garage.cars = garage.cars.filter((q) => q !== c);
  save();
  if (c!.model.startsWith("/engine/cars/")) rmSync(resolve(web, "public", c!.model.slice(1)), { force: true });
  console.log(`[car] ${removing} is out of the garage`);
  process.exit(0);
}

const src = opt("file");
if (!src) stop(["--file: the model, a .glb"]);
const { g, boxes, whole, bytes } = readGlb(resolve(process.env.INIT_CWD ?? process.cwd(), src!));
const size = whole.getSize(new THREE.Vector3());
if (argv.includes("--inspect")) {
  console.log(`${basename(src!)}: ${(bytes / 1e6).toFixed(1)} MB, ${size.toArray().map((v) => v.toFixed(2)).join(" × ")} (x × y × z)`);
  console.log(`materials: ${(g.materials ?? []).map((m) => m.name).join(", ")}`);
  for (const [n, b] of boxes) if (!b.isEmpty()) console.log(`  ${n}: ${b.min.toArray().map((v) => v.toFixed(2)).join(", ")} … ${b.max.toArray().map((v) => v.toFixed(2)).join(", ")}`);
  process.exit(0);
}

const name = opt("name") ?? "";
const id = opt("id") ?? name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const front = list("front");
const rear = list("rear");
const spec: CarSpec = {
  id,
  name,
  model: `/engine/cars/${id}.glb`,
  ...(opt("credit") && { credit: opt("credit") }),
  licence: opt("licence") ?? "",
  ...(opt("paint") && { paint: opt("paint") }),
  mass: num("mass", 1400),
  drive: (opt("drive") ?? "fwd") as CarSpec["drive"],
  torque: num("torque", 250),
  redline: num("redline", 6200),
  gears: list("gears")?.map(Number) ?? [3.7, 2.05, 1.36, 1.03, 0.82],
  final: num("final", 3.8),
  topSpeed: num("topSpeed", 120),
  grip: num("grip", 1),
  ...(opt("turn") && { turn: num("turn", 0) }),
  ...(opt("scale") && { scale: num("scale", 1) }),
  ...(front && rear && { wheels: { front, rear } }),
};
const materials = { paint: list("paintMaterial"), lamps: list("lampMaterials"), rubber: list("tyreMaterials") };
if (Object.values(materials).some(Boolean)) spec.materials = JSON.parse(JSON.stringify(materials));

const bad = checkCar(spec);
if (!spec.credit) bad.push("--credit: who made the model, to be shown on screen while it is driven");
if (garage.cars.some((c) => c.id === id)) bad.push(`another name or --id: there is a "${id}" already`);
if (bytes > 20e6) bad.push(`a lighter model: ${(bytes / 1e6).toFixed(0)} MB is more than every player should download (20 MB at most; \`npx @gltf-transform/cli optimize\` usually takes nine tenths off)`);
if ((g.images ?? []).some((i) => i.uri && !i.uri.startsWith("data:"))) bad.push("a model with its textures inside it: this one points at files beside it");
// a quarter turn swaps width and length; the scale makes them metres
const turned = Math.abs(Math.round((spec.turn ?? 0) / 90)) % 2 === 1;
const k = spec.scale ?? 1;
const [w, l] = (turned ? [size.z, size.x] : [size.x, size.z]).map((v) => v * k) as [number, number];
if (!(l > 2 && l < 8 && w > 1.1 && w < 3)) bad.push(`its size in metres, facing +z: this one is ${w.toFixed(2)} wide and ${l.toFixed(2)} long (--scale, --turn)`);
for (const [axle, names] of [["front", front ?? ["wheels.front"]], ["rear", rear ?? ["wheels.rear"]]] as const)
  for (const n of names) if (!boxes.has(n) || boxes.get(n)!.isEmpty()) bad.push(`the ${axle} wheels: no node "${n}" with a mesh in it (--front, --rear; \`--inspect\` lists what there is)`);
const has = new Set((g.materials ?? []).map((m) => m.name));
for (const n of Object.values(materials).flatMap((v) => v ?? [])) if (!has.has(n)) bad.push(`a material called "${n}": there is none (there: ${[...has].join(", ")})`);
if (bad.length) stop(bad);

mkdirSync(resolve(web, "public/engine/cars"), { recursive: true });
copyFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), src!), resolve(web, "public", spec.model.slice(1)));
garage.cars.push(spec);
save();
console.log(`[car] ${name} is in the garage: \`?car=${id}\`, or G at the wheel${materials.paint || has.has("paint") ? "" : "\n[car] it has no paint material named, so --paint does nothing (--paintMaterial)"}${materials.lamps || has.has("lights") ? "" : "\n[car] it has no lamps named, so none will light (--lampMaterials)"}`);
