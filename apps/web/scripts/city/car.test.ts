import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { Drivetrain, gripOn, torqueAt } from "../../engine/actors/drivetrain";
import { checkCar, pickCar, type Garage } from "../../engine/actors/garage";
import { ASPHALT, GRASS, SETTS } from "../../engine/city/surface-map";
import { world } from "../../engine/render/uniforms";
import { RoadIndex, along } from "../../engine/city/road-plan";
import { testDrive } from "./drive";

const garage = JSON.parse(readFileSync(resolve(__dirname, "../../world/cars.json"), "utf8")) as Garage;

test("every car in the garage can be driven, and its model is there", () => {
  assert.ok(garage.cars.some((c) => c.id === garage.default));
  assert.equal(new Set(garage.cars.map((c) => c.id)).size, garage.cars.length);
  for (const c of garage.cars) {
    assert.deepEqual(checkCar(c), [], c.id);
    if (!c.model.startsWith("builtin:")) {
      const f = resolve(__dirname, "../../public", c.model.slice(1));
      assert.ok(existsSync(f) && statSync(f).size < 20e6, f);
      assert.ok(c.credit, `${c.id}: a model from elsewhere is credited`);
    }
  }
  assert.equal(pickCar(garage, "stad")!.id, "stad");
  assert.equal(pickCar(garage, "no-such-car")!.id, garage.default);
});

test("the engine pulls hardest in the middle and gives up at the red", () => {
  assert.ok(torqueAt(3500, 7000) === 1 && torqueAt(900, 7000) < 0.85 && torqueAt(7600, 7000) === 0);
});

test("the gearbox: up through the gears under way, down again to a stop, governed at the top", () => {
  const spec = garage.cars.find((c) => c.id === "porsche-911")!;
  const t = new Drivetrain(spec, 0.34);
  let v = 0;
  let to100 = 0;
  for (let i = 0; i < 120 * 40; i++) {
    v += (Math.min(t.step(1 / 120, v, 1), spec.mass * 9.81 * 1.1) / spec.mass) * (1 / 120);
    if (!to100 && v > 100 / 3.6) to100 = i / 120;
  }
  assert.ok(to100 > 3 && to100 < 6, `0–100 in ${to100.toFixed(1)} s`);
  assert.ok(v * 3.6 > spec.topSpeed * 0.93 && v * 3.6 <= spec.topSpeed + 0.5, `${(v * 3.6).toFixed(0)} km/h`);
  assert.ok(t.gear >= 2);
  for (let i = 0; i < 120 * 8; i++) t.step(1 / 120, (v *= 0.995), 0);
  assert.equal(t.gear, 0);
});

test("grip: less on setts than asphalt, less wet than dry, least on snow", () => {
  for (const s of [ASPHALT, SETTS, GRASS]) assert.ok(gripOn(s, 0, 0) > gripOn(s, 1, 0) && gripOn(s, 1, 0) > gripOn(s, 0, 1));
  assert.ok(gripOn(ASPHALT, 0, 0) > gripOn(SETTS, 0, 0) && gripOn(SETTS, 0, 0) > gripOn(GRASS, 0, 0));
});

test("on the road: it pulls away, holds a lane, and stops as a car does — further in the wet, furthest in the snow", async () => {
  const { car, data, keys, run } = await testDrive();
  const index = new RoadIndex(data);
  // the straightest long road over land: how far it runs before it is a metre off the line it starts on
  const straight = (q: (typeof index.lines)[number]) => {
    const a = along(q, 5);
    let s = 5;
    while (s < q.length - 2) {
      const b = along(q, s + 1);
      if (Math.abs((b.x - a.x) * -a.uz + (b.z - a.z) * a.ux) > 1) break;
      s++;
    }
    return s;
  };
  const l = index.lines.filter((q) => !q.st.bridge).sort((a, b) => straight(b) - straight(a))[0]!;
  const p = along(l, 5);
  const place = () => {
    car.teleport(p.x, p.z, Math.atan2(p.ux, p.uz));
    keys({});
    run(0.6);
  };
  place();
  assert.equal(car.info.wheelsInContact, 4);
  for (const g of car.info.tyreGap) assert.ok(Math.abs(g) < 0.1, `tyres ${g} over the road`);
  const at = car.info.position;
  run(3);
  assert.ok(Math.hypot(car.info.position[0] - at[0], car.info.position[2] - at[2]) < 0.15, "it stands where it is parked");

  const stop: number[] = [];
  for (const [wet, snow] of [[0, 0], [1, 0], [0, 1]] as const) {
    world.uWet.value = wet;
    world.uSnow.value = snow;
    place();
    keys({ w: true });
    const t = run(12, () => car.info.kmh > 45);
    assert.ok(t < 11.9, `it reaches 45 km/h, not ${car.info.kmh.toFixed(0)} (wet ${wet}, snow ${snow}, ${straight(l)} m of ${l.st.name})`);
    keys({ s: true });
    const from = car.info.position;
    run(12, () => car.info.kmh < 1);
    stop.push(Math.hypot(car.info.position[0] - from[0], car.info.position[2] - from[2]));
  }
  world.uWet.value = world.uSnow.value = 0;
  const [dry, wet, snow] = stop as [number, number, number];
  // v² / 2μg from 45 km/h: 8 m at μ 1
  assert.ok(dry > 7 && dry < 13, `dry ${dry.toFixed(1)} m`);
  assert.ok(wet > dry * 1.15 && snow > wet * 1.2, `wet ${wet.toFixed(1)} m, snow ${snow.toFixed(1)} m`);
  assert.equal(car.info.splashes, 0);
});
