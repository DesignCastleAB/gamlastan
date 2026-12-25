import assert from "node:assert/strict";
import { test } from "node:test";
import { area, assembleRings, chainWays, clipToRect, lessTaken, mainlandLand, type Rect, type XZ } from "./land";

// a box 200 m square on the origin: -z is north
const BOX: Rect = { x0: -100, z0: -100, x1: 100, z1: 100 };
const NONE = { outer: [], inner: [] };

function inside(p: XZ, poly: XZ[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const land = (outlines: XZ[][], p: XZ) => outlines.some((o) => inside(p, o));
const total = (outlines: XZ[][]) => outlines.reduce((s, o) => s + Math.abs(area(o)), 0);

test("ways drawn head to tail are chained in their own direction", () => {
  const chains = chainWays([[[10, 0], [20, 0]], [[0, 0], [10, 0]], [[20, 0], [30, 5]]]);
  assert.equal(chains.length, 1);
  assert.deepEqual(chains[0], [[0, 0], [10, 0], [20, 0], [30, 5]]);
});

test("a multipolygon's ways close into a ring whichever way each is drawn", () => {
  const { rings, open } = assembleRings([[[0, 0], [10, 0]], [[10, 10], [10, 0]], [[10, 10], [0, 10], [0, 0]], [[50, 50], [60, 50]]]);
  assert.equal(rings.length, 1);
  assert.equal(Math.abs(area(rings[0]!)), 100);
  assert.equal(open, 1);
});

test("the land is to the left of the coast: walked westward, the south", () => {
  const { outlines } = mainlandLand(BOX, [[[150, 0], [-150, 0]]], NONE);
  assert.equal(Math.round(total(outlines)), 200 * 100);
  assert.ok(land(outlines, [0, 50]), "south of the coast is land");
  assert.ok(!land(outlines, [0, -50]), "north of it is sea");
});

test("walked eastward, the north", () => {
  const { outlines } = mainlandLand(BOX, [[[-150, 0], [150, 0]]], NONE);
  assert.equal(Math.round(total(outlines)), 200 * 100);
  assert.ok(land(outlines, [0, -50]));
  assert.ok(!land(outlines, [0, 50]));
});

test("a coast in several ways, round a corner of the box", () => {
  // in from the west edge, east to the middle, then north out through the north edge: land to the left is the
  // north-west quarter
  const { outlines } = mainlandLand(BOX, [[[0, 0], [0, -150]], [[-150, 0], [0, 0]]], NONE);
  assert.equal(Math.round(total(outlines)), 100 * 100);
  assert.ok(land(outlines, [-50, -50]));
  assert.ok(!land(outlines, [50, -50]));
  assert.ok(!land(outlines, [-50, 50]));
});

test("a sound through the box leaves land on both shores", () => {
  // north shore walked eastward (land north), south shore walked westward (land south): water between z -20 and 20
  const { outlines } = mainlandLand(BOX, [[[-150, -20], [150, -20]], [[150, 20], [-150, 20]]], NONE);
  assert.equal(outlines.length, 2);
  assert.equal(Math.round(total(outlines)), 2 * 200 * 80);
  assert.ok(land(outlines, [0, -60]) && land(outlines, [0, 60]));
  assert.ok(!land(outlines, [0, 0]));
});

test("with no coast the box is land, less its lakes — an island in a lake stays", () => {
  const lake: XZ[] = [[-40, -40], [40, -40], [40, 40], [-40, 40]];
  const holm: XZ[] = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const { outlines, holes } = mainlandLand(BOX, [], { outer: [lake], inner: [holm] });
  assert.equal(Math.round(total(outlines)), 200 * 200 - 80 * 80 + 20 * 20);
  assert.equal(holes, 0, "the land is cut through the lake, so no outline has a hole");
  assert.ok(land(outlines, [0, 0]), "the island in the lake");
  assert.ok(!land(outlines, [25, 25]), "the lake");
  assert.ok(land(outlines, [80, 80]) && land(outlines, [-80, 0]) && land(outlines, [0, -80]));
});

test("a pond too small to matter is left as ground, and counted", () => {
  const pond: XZ[] = [[-5, -5], [5, -5], [5, 5], [-5, 5]];
  const { outlines, holes } = mainlandLand(BOX, [], { outer: [pond], inner: [] });
  assert.equal(outlines.length, 1);
  assert.equal(holes, 1);
});

test("a box of open sea with an island in it is only the island, when all that is known to be dry stands on it", () => {
  // an island's coast is walked with the land on the left: seen north-up, anticlockwise
  const isle: XZ[] = [[-20, 20], [20, 20], [20, -20], [-20, -20], [-20, 20]];
  const { outlines } = mainlandLand(BOX, [isle], NONE, [[0, 0], [5, 5]]);
  assert.equal(outlines.length, 1);
  assert.equal(Math.round(total(outlines)), 40 * 40);
});

test("an island that runs past the box is cut to it", () => {
  const isle: XZ[] = [[-50, -50], [150, -50], [150, 50], [-50, 50]];
  const cut = clipToRect(isle, BOX);
  assert.equal(cut.length, 1);
  assert.equal(Math.round(Math.abs(area(cut[0]!))), 150 * 100);
  assert.deepEqual(clipToRect([[-5, -5], [5, -5], [5, 5], [-5, 5]], BOX)[0], [[-5, -5], [5, -5], [5, 5], [-5, 5]], "one inside it is left as it is");
});

test("land an earlier area has taken is not laid twice", () => {
  const mine: XZ[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const theirs: XZ[] = [[50, -10], [200, -10], [200, 110], [50, 110]];
  const left = lessTaken([mine], [theirs]);
  assert.equal(Math.round(total(left)), 50 * 100);
});

test("two outlines that share an edge stay two when nothing of them is taken", () => {
  const a: XZ[] = [[0, 0], [50, 0], [50, 100], [0, 100]];
  const b: XZ[] = [[50, 0], [100, 0], [100, 100], [50, 100]];
  const far: XZ[] = [[500, 500], [600, 500], [600, 600], [500, 600]];
  assert.equal(lessTaken([a, b], [far]).length, 2);
  const touching: XZ[] = [[90, -10], [200, -10], [200, 110], [90, 110]];
  const left = lessTaken([a, b], [touching]);
  assert.equal(left.length, 2);
  assert.equal(Math.round(total(left)), 50 * 100 + 40 * 100);
});
