import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { shore, crowdLevel } from "../../engine/actors/city-audio";
import type { CityData } from "../../engine/city/osm-city";

const city: CityData = JSON.parse(readFileSync(resolve(__dirname, "../../world/gamla-stan.json"), "utf8"));

test("the waterfront mix follows the quay, even halfway between mapped points", () => {
  const edge = city.islands.find(i => i.name === "Stadsholmen")!.outline;
  const [a, b] = [edge[0]!, edge[1]!];
  assert.ok(shore(city, { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2 }).distance < 1e-5);
  assert.ok(shore(city, { x: 2, z: 4 }).distance > 100);
});

test("Stortorget quietens at night and in the rain and cannot be heard across town", () => {
  assert.equal(crowdLevel(5, 0, 0), 1);
  assert.ok(crowdLevel(5, 1, 0) < 0.5);
  assert.ok(crowdLevel(5, 0, 1) < 0.5);
  assert.equal(crowdLevel(115, 0, 0), 0);
});
