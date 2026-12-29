/**
 * The garage: which cars there are to drive (world/cars.json), and what a car
 * must say about itself to be one.
 *
 * A car is a model and a few figures off its data sheet. The model is either a
 * glTF under `public/` or one of the engine's own (`builtin:hatch`, `estate`,
 * `van`; actors/car-model.ts). To add one: `pnpm --filter web car:add`, which
 * checks the file and writes the entry (README.md, "Adding a car").
 */
export interface CarSpec {
  id: string;
  name: string;
  /** a URL under `public/`, or `builtin:<shape>` */
  model: string;
  /** shown on screen while the car is in the world, when its licence asks for it */
  credit?: string;
  licence: string;
  /** the body's colour, for a model with a paint material; as the file has it without one */
  paint?: string;
  /** half extents of the chassis box, m (x across, y, z along); from the model's own bounds without it */
  half?: [number, number, number];
  /** kg */
  mass: number;
  drive: "awd" | "fwd" | "rwd";
  /** the engine's most, Nm */
  torque: number;
  redline: number;
  /** ratios, first to top, and the final drive's */
  gears: number[];
  final: number;
  /** km/h, where the governor closes the throttle */
  topSpeed: number;
  /** its tyres, against an ordinary car's 1 */
  grip: number;
  /** a model not in the engine's shape: degrees to turn it so that it faces +z, and metres per unit of it */
  turn?: number;
  scale?: number;
  /** the names its wheels go by: nodes holding the wheels (or a wheel) of each axle */
  wheels?: { front: string[]; rear: string[] };
  /** the names its materials go by, for paint, lamps and tyres */
  materials?: { paint?: string[]; lamps?: string[]; rubber?: string[] };
}

export interface Garage {
  default: string;
  cars: CarSpec[];
}

/** What is wrong with an entry, in words; nothing when it can be driven. */
export function checkCar(c: Partial<CarSpec>): string[] {
  const bad: string[] = [];
  const num = (k: keyof CarSpec, lo: number, hi: number, unit: string) => {
    const v = c[k];
    if (typeof v !== "number" || !(v >= lo && v <= hi)) bad.push(`${k}: ${lo}–${hi} ${unit}, not ${v}`);
  };
  if (!c.id || !/^[a-z0-9-]+$/.test(c.id)) bad.push("id: small letters, digits and dashes");
  if (!c.name) bad.push("name: what to call it");
  if (!c.model || !(/^builtin:(hatch|estate|van)$/.test(c.model) || /^\/[\w./-]+\.glb$/.test(c.model))) bad.push("model: a .glb under public/, or builtin:hatch|estate|van");
  if (!c.licence) bad.push("licence: whose it is, and on what terms it may be shown");
  num("mass", 300, 5000, "kg");
  num("torque", 40, 2000, "Nm");
  num("redline", 3000, 12000, "rpm");
  num("final", 1, 8, "");
  num("topSpeed", 20, 250, "km/h");
  num("grip", 0.5, 2, "");
  if (!["awd", "fwd", "rwd"].includes(c.drive ?? "")) bad.push("drive: awd, fwd or rwd");
  if (!c.gears?.length || c.gears.some((g, i) => !(g > 0) || (i > 0 && g >= c.gears![i - 1]!))) bad.push("gears: ratios, each lower than the one before");
  return bad;
}

/** The car asked for (`?car=`, or the last one driven), else the garage's first choice. */
export function pickCar(g: Garage, asked: string | null): CarSpec | null {
  return g.cars.find((c) => c.id === asked) ?? g.cars.find((c) => c.id === g.default) ?? g.cars[0] ?? null;
}
