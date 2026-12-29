import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, lookFor } from "../../engine/render/grade";

test("each hour and weather has its own look, and the blends stay between them", () => {
  const none = { golden: 0, night: 0, overcast: 0, snow: 0 };
  assert.deepEqual(lookFor(none), LOOKS.noon);
  assert.deepEqual(lookFor({ ...none, night: 1 }), LOOKS.night);
  assert.ok(lookFor({ ...none, golden: 1 }).gain[2] < lookFor(none).gain[2], "the golden hour is warmer");
  assert.ok(lookFor({ ...none, overcast: 1 }).saturation < 1);
  for (let i = 0; i < 81; i++) {
    const l = lookFor({ golden: (i % 3) / 2, night: (Math.floor(i / 3) % 3) / 2, overcast: (Math.floor(i / 9) % 3) / 2, snow: (Math.floor(i / 27) % 3) / 2 });
    assert.ok(l.contrast >= 1 && l.contrast < 1.1 && l.saturation >= 0.89 && l.saturation <= 1.13);
  }
  assert.deepEqual(LOOKS.noon.lift, [0, 0.002, 0.008], "the looks themselves are not changed by blending");
});
