import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { CityData } from "../../engine/city/osm-city";
import { planMarks } from "../../engine/city/road-marks";
import { RoadIndex, along, applyRoads, carriageway, carriesOn, lanesOf, project, type RoadsData } from "../../engine/city/road-plan";
import { ASPHALT, PAVEMENT } from "../../engine/city/surface-map";
import { setTerrain } from "../../engine/city/terrain";

const read = (f: string) => JSON.parse(readFileSync(resolve(__dirname, "../../world", f), "utf8"));
const before = read("gamla-stan.json") as CityData;
const roads = read("roads.json") as RoadsData;
const data = applyRoads(read("gamla-stan.json") as CityData, roads);
const T = setTerrain(data);
const index = new RoadIndex(data);
const marks = planMarks(data, T.surfaces);

test("lanes: as mapped, and as wide as lanes are", () => {
  assert.deepEqual(lanesOf({ kind: "tertiary", width: 8 }, { lanes: 3, fwd: 1, back: 2 }), [2, 1]);
  assert.deepEqual(lanesOf({ kind: "tertiary", width: 8 }, { lanes: 2, oneway: true }), [0, 2]);
  assert.deepEqual(lanesOf({ kind: "tertiary", width: 8 }, { lanes: 2 }), [1, 1]);
  assert.equal(carriageway({ kind: "tertiary", width: 8 }, { lanes: 2 }), 7.1);
  assert.equal(carriageway({ kind: "tertiary", width: 8 }, undefined), 8);
});

test("along: right of a road going north is east", () => {
  const l = index.lines[0]!;
  const fake = { ...l, st: { ...l.st, points: [[0, 0], [0, -10]] as [number, number][] }, s: [0, 10], length: 10 };
  const p = along(fake, 5, 2);
  assert.ok(Math.abs(p.x - 2) < 1e-9 && Math.abs(p.z + 5) < 1e-9);
  assert.ok(Math.abs(project(fake, 3, -4).side - 3) < 1e-9);
});

test("the plan moves no road and makes none", () => {
  assert.deepEqual(data.streets.map((s) => [s.id, s.points, !!s.road]), before.streets.map((s) => [s.id, s.points, !!s.road]));
  for (const id of Object.keys(roads.ways)) assert.ok(before.streets.find((s) => s.id === +id)?.road, `${id} is a car road`);
});

test("every road over land is asphalt down its middle, and no pavement stands in it", () => {
  let on = 0;
  let all = 0;
  for (const l of index.lines) {
    if (l.st.bridge) continue;
    for (let s = 0.5; s < l.length; s += 1) {
      const p = along(l, s);
      all++;
      assert.notEqual(T.surfaces.at(p.x, p.z), PAVEMENT, `${l.st.name} at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`);
      if (T.surfaces.at(p.x, p.z) === ASPHALT) on++;
    }
  }
  assert.ok(on / all > 0.99, `${on} of ${all}`);
});

test("roads run on into one another: few ways end with none to follow", () => {
  // a dead end by accident of the plan would show as a way with no way on from its last point
  let loose = 0;
  for (const l of index.lines) {
    const e = l.st.points.at(-1)!;
    const on = [...index.near(e[0], e[1])].some((b) => b !== l && project(b, e[0], e[1]).d < 0.6);
    if (!on) loose++;
  }
  assert.ok(loose <= 16, `${loose} ways end without another`);
  assert.ok(index.lines.some((a) => index.lines.some((b) => a !== b && carriesOn(a, b))));
});

test("no signal, sign or parked car stands in a driving lane", () => {
  const { ways } = roads;
  for (const p of marks.poles) {
    const l = index.at(p.at[0], p.at[1], -0.6);
    assert.ok(!l || (l.st.bridge && ways[l.st.id]), `${p.k} at ${p.at}`);
  }
  for (const b of marks.bays) assert.equal(index.at(b.at[0], b.at[1], 0.2), null, `bay at ${b.at}`);
});

test("signals face the traffic they hold", () => {
  const signals = marks.poles.filter((p) => p.k === "signal");
  assert.ok(signals.length >= 10);
  for (const p of signals) {
    let ok = false;
    for (const l of index.near(p.at[0], p.at[1])) {
      const q = along(l, project(l, p.at[0], p.at[1]).s);
      const c = Math.cos(p.heading - Math.atan2(q.ux, q.uz));
      if (c > 0.8 || (!l.way.oneway && c < -0.8)) ok = true;
    }
    assert.ok(ok, `signal at ${p.at}`);
  }
});

test("lines stop at a zebra", () => {
  const z = roads.nodes.find((n) => n.zebra && n.way)!;
  const near = marks.strokes.filter((s) => s.width < 0.2 && s.pts.some((p) => Math.hypot(p[0] - z.at[0], p[1] - z.at[1]) < 1.4));
  assert.equal(near.length, 0);
});

test("the kerb stands up beside the road and drops at a crossing", () => {
  const S = T.surfaces;
  const n = roads.nodes.find((q) => q.zebra && q.way)!;
  assert.ok(S.rise(n.at[0], n.at[1]) < 0.03);
  assert.ok(Math.abs(S.rise(n.at[0] + 200, n.at[1] + 200) - 0.12) < 0.1);
});
