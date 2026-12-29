import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DynamicResolution } from "../../engine/core/resolution";
import { nearestSitSpot, sitSpots } from "../../engine/actors/sit-spots";
import { Vector4 } from "three";
import { ferryPose } from "../../engine/actors/ferry";
import { forecast } from "../../engine/render/weather";
import { Promenade } from "../../engine/actors/promenade";
import { pointInPolygon } from "../../engine/city/roof-kit";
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

test("pairs keep separate feet on the square, pause face to face, then walk on together", () => {
  const ring = city.squares.find(s => s.name === "Stortorget")!.outline;
  const left = { x: 0, z: 0, heading: 0 }, right = { ...left };
  for (let i = 0; i < 5; i++) {
    const group = new Promenade(i);
    let stops = 0;
    for (let frame = 0; frame < 3600; frame++) {
      group.update(1 / 30, 0, 0);
      group.pose(0, left);
      assert.ok(pointInPolygon(left.x, left.z, ring));
      if (group.members === 2) {
        group.pose(1, right);
        assert.ok(pointInPolygon(right.x, right.z, ring));
        assert.ok(Math.hypot(left.x - right.x, left.z - right.z) > 1);
        if (group.talking > 0.99) assert.ok(Math.cos(left.heading - right.heading) < -0.99);
      }
      if (!group.walking) stops++;
    }
    assert.ok(stops > 0 && group.distance > 50);
  }
});

test("the ferry circuit clears the islands and keeps a unit heading", () => {
  const pos = new Vector4();
  for (let t = 0; t < 280; t += 0.5) {
    ferryPose(t, pos);
    assert.ok(shore(city, { x: pos.x, z: pos.y }).distance > 22);
    assert.ok(Math.abs(Math.hypot(pos.z, pos.w) - 1) < 1e-6);
  }
});

test("players see the same simulated showers, with snow during the Christmas week", () => {
  const day = Date.UTC(2026, 8, 1);
  const seen = new Set<string>();
  for (let i = 0; i < 120; i++) {
    const t = day + i * 6 * 3600000;
    seen.add(forecast(t, false));
    assert.equal(forecast(t, false), forecast(t + 30000, false));
    assert.equal(forecast(t, true), "snow");
  }
  assert.deepEqual(seen, new Set(["rain", "clear", "overcast"]));
});

test("two visitors can choose adjacent quay seats without overlapping", () => {
  const seats = sitSpots(city);
  const a = nearestSitSpot(seats, 342, -1)!;
  const b = nearestSitSpot(seats, a.x, a.z, seat => Math.hypot(seat.x - a.x, seat.z - a.z) < 0.7)!;
  assert.ok(b.distance > 1 && b.distance < 1.5);
  assert.equal(a.facing, b.facing);
});

test("resolution ignores isolated stalls, adapts within bounds and recovers gradually", () => {
  const r = new DynamicResolution();
  const frames = (n: number, ms: number) => { for (let i = 0; i < n; i++) r.sample(ms); };
  frames(30, 2000);
  frames(45, 40);
  assert.equal(r.scale, 1);
  frames(45, 40);
  assert.equal(r.scale, 0.9);
  frames(450, 40);
  assert.equal(r.scale, 0.7);
  frames(360, 15);
  assert.equal(r.scale, 0.7);
  frames(1440, 15);
  assert.equal(r.scale, 1);
});
