/**
 * Drive every car road of the town with the engine's own car, in its own
 * physics: along each way as mapped, from its start to its end, at a town
 * pace, and say where the car was stopped, left the road or hit something.
 *
 *   pnpm --filter web city:drive            # every road
 *   PART=2/4 pnpm --filter web city:drive  # a quarter of them, to run beside the other three
 *   CAR=kombi pnpm --filter web city:drive  # another of the built-in cars (a glTF needs a browser; the physics is the same)
 */
import { RoadIndex, along, project, type Line } from "../../engine/city/road-plan";
import { testDrive } from "./drive";

async function main() {
  const { car, data, keys, run } = await testDrive(process.env.CAR ?? "stad");
  const index = new RoadIndex(data);
  const t0 = performance.now();
  const bad: string[] = [];
  let metres = 0;
  let n = 0;
  let worst = 0;
  const [part, parts] = (process.env.PART ?? "1/1").split("/").map(Number) as [number, number];
  for (const [i, l] of index.lines.filter((q) => q.length >= 12).entries()) {
    if (i % parts !== part - 1) continue;
    const a = along(l, 3);
    // in the right-hand lane of a two-way road
    const lane = l.way.oneway ? 0 : l.half / 2;
    const p0 = along(l, 3, lane);
    car.teleport(p0.x, p0.z, Math.atan2(a.ux, a.uz));
    keys({});
    run(0.4);
    const start = car.info;
    let off = 0;
    let still = 0;
    let s = 3;
    const took = run(l.length / 3 + 12, () => s > l.length - 4 || still > 2.5, () => {
      const i = car.info;
      const [x, , z] = i.position;
      s = project(l, x, z).s;
      off = Math.max(off, Math.abs(project(l, x, z).side - lane));
      still = Math.abs(i.speed) < 0.4 ? still + 1 / 60 : 0;
      steer(l, s, lane, x, z, i.heading, i.speed);
    });
    const end = car.info;
    n++;
    metres += l.length;
    worst = Math.max(worst, off);
    const why = [s <= l.length - 4 && `stopped at ${s.toFixed(0)} of ${l.length.toFixed(0)} m`, end.splashes > start.splashes && "in the water", end.impacts > start.impacts && "hit something", off > l.half + 1 && `${off.toFixed(1)} m off its lane`].filter(Boolean);
    if (why.length) bad.push(`  ${l.st.name || "-"} #${l.st.id} ${l.st.kind}: ${why.join(", ")} at (${end.position.map((v) => v.toFixed(1)).join(", ")}) after ${took.toFixed(0)} s`);
  }
  for (const b of bad) console.log(b);
  console.log(`[drive] ${n - bad.length} of ${n} roads (${(metres / 1000).toFixed(1)} km) driven end to end; at most ${worst.toFixed(1)} m from the lane; ${((performance.now() - t0) / 1000).toFixed(0)} s`);

  function steer(l: Line, s: number, lane: number, x: number, z: number, heading: number, v: number) {
    const look = along(l, Math.min(s + 4 + Math.max(v, 0) * 0.55, l.length), lane);
    let e = Math.atan2(look.x - x, look.z - z) - heading;
    e = Math.atan2(Math.sin(e), Math.cos(e));
    // the bend ahead says how fast
    const far = along(l, Math.min(s + 16, l.length), lane);
    const near = along(l, s, lane);
    const bend = Math.abs(Math.atan2(Math.sin(Math.atan2(far.ux, far.uz) - Math.atan2(near.ux, near.uz)), Math.cos(Math.atan2(far.ux, far.uz) - Math.atan2(near.ux, near.uz))));
    const want = Math.max(3.5, 9.5 - bend * 8 - Math.abs(e) * 8);
    // + turns left, towards +x
    keys({ w: v < want, s: v > want + 1.5, a: e > 0.035, d: e < -0.035 });
  }
}
void main();
