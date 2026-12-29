import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { Group } from "three";
import { Emotes } from "../../engine/actors/emotes";
import { nearestSitSpot, SIT_REACH, sitSpots } from "../../engine/actors/sit-spots";
import type { CityData } from "../../engine/city/osm-city";
import { pointInPolygon } from "../../engine/city/roof-kit";
import { overview, placeNames } from "../../src/lib/minimap";

const data: CityData = JSON.parse(readFileSync(resolve(__dirname, "../../world/gamla-stan.json"), "utf8"));

test("the overview fits all islands and a click inverts the same projection", () => {
  const w = 216, h = 136;
  const map = overview(data, w, h);
  for (const island of data.islands) {
    for (const [x, z] of island.outline) {
      const px = w / 2 + (x - map.x) * map.scale;
      const py = h / 2 + (z - map.z) * map.scale;
      assert.ok(px > 0 && px < w && py > 0 && py < h);
      const click = map.unproject(px, py);
      assert.ok(Math.hypot(click.x - x, click.z - z) < 1e-8);
    }
  }
});

test("the minimap names the starting square, the parked car's road and open water", () => {
  const locate = placeNames(data);
  assert.equal(locate(2, 4), "Stortorget");
  assert.equal(locate(269.3, -103.3), "Skeppsbron");
  assert.equal(locate(800, 800), "Gamla Stan");
});

test("a bench seat follows its mesh and leaves room to stand clear of its colliders", () => {
  const bench = { x: -1.34, z: 3.86, facing: -Math.PI / 2 };
  const spots = sitSpots(data, [bench]);
  const seat = nearestSitSpot(spots, bench.x, bench.z)!;
  assert.equal(seat.kind, "bench");
  assert.equal(seat.facing, bench.facing);
  assert.ok(seat.x < bench.x && seat.distance < SIT_REACH);
  assert.ok(Math.hypot(seat.distance, 0.55) > 0.28 + 0.3 + 0.02);
  const pose = new Emotes(new Group());
  pose.seat = seat.kind;
  const offset = pose.update(1, true, false);
  assert.ok(Math.abs(seat.distance + offset.forward) < 0.12);
  const benchDrop = offset.drop;
  assert.deepEqual(pose.update(1, false, false), { forward: 0, drop: 0, turn: 0 });
  pose.seat = "ground";
  assert.ok(pose.update(1, true, false).drop > benchDrop);
});

test("without furniture only the waterfront offers seats and each faces out to sea", () => {
  const island = data.islands.find(i => i.name === "Stadsholmen")!;
  const spots = sitSpots(data);
  assert.ok(spots.length > 0);
  for (const { x, z, facing, kind } of spots) {
    assert.equal(kind, "quay");
    assert.ok(pointInPolygon(x, z, island.outline));
    assert.ok(!pointInPolygon(x + Math.sin(facing), z + Math.cos(facing), island.outline));
  }
  assert.equal(nearestSitSpot([], 0, 0), null);
});
