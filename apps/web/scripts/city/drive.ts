import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { Car } from "../../engine/actors/car";
import type { Garage } from "../../engine/actors/garage";
import type { CityData } from "../../engine/city/osm-city";
import { applyRoads, type RoadsData } from "../../engine/city/road-plan";
import { CityPhysics, loadRapier } from "../../engine/physics/city-physics";

/** The car without a browser: the engine's own `Car` in the town's own physics, for the drive probe and the tests. */
const read = (f: string) => JSON.parse(readFileSync(resolve(__dirname, "../../world", f), "utf8"));

export async function testDrive(id = "stad", plan = true) {
  const g = globalThis as Record<string, unknown>;
  const noop = () => {};
  const events = { addEventListener: noop, removeEventListener: noop };
  // (Rapier takes its clock from the window, where there is one)
  g.window ??= { ...events, setTimeout, performance };
  g.document ??= { ...events, hidden: false };
  const data = read("gamla-stan.json") as CityData;
  if (plan) applyRoads(data, read("roads.json") as RoadsData);
  const physics = new CityPhysics(await loadRapier(), data);
  const garage = read("cars.json") as Garage;
  const spec = garage.cars.find((c) => c.id === id)!;
  const car = new Car({
    spec,
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    canvas: { ...events } as unknown as HTMLCanvasElement,
    renderer: { getSize: (v: THREE.Vector2) => v.set(1280, 720) } as unknown as THREE.WebGLRenderer,
    prepare: noop,
    physics: () => Promise.resolve(physics),
  });
  const log = console.info;
  console.info = noop;
  await car.enter();
  console.info = log;
  const keys = (on: Partial<Record<"w" | "a" | "s" | "d" | "space", boolean>>) => {
    for (const [k, code] of [["w", "KeyW"], ["a", "KeyA"], ["s", "KeyS"], ["d", "KeyD"], ["space", "Space"]] as const) car.press(code, !!on[k]);
  };
  /** run the car for `s` seconds, or until `until` says so; how long it took */
  const run = (s: number, until?: () => boolean, each?: () => void): number => {
    let t = 0;
    while (t < s) {
      each?.();
      car.update(1000 / 60);
      t += 1 / 60;
      if (until?.()) break;
    }
    return t;
  };
  return { car, data, physics, keys, run, garage };
}
