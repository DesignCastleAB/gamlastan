/**
 * `pnpm city:walk` — walk every street of Gamla Stan, headless, and say where a walker gets stuck.
 *
 * Builds the city's physics (engine/physics/city-physics.ts) from world/gamla-stan.json and puts a
 * capsule on it with the walker's own controller settings (engine/actors/walker.ts): then, for every
 * street both ways, and onto every bridge from the land 8 m off each of its ends, it walks him along
 * the line with W held, and reports each route he does not finish — stuck (no progress for 3 s) or in
 * the water. No browser, no renderer: a few seconds for the whole town.
 *
 *   pnpm city:walk            walking pace (1.7 m/s, 60 Hz — the pace the autostep is weakest at)
 *   SPEED=4.8 pnpm city:walk  running
 *   ONLY=Bredgränd pnpm city:walk
 *
 * What it cannot tell: a route that runs through a house because OpenStreetMap draws a way through a
 * building passage the city has no opening for — those are reported like any other, and are known.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import RAPIER from "@dimforge/rapier3d-compat";
import type { CityData } from "../../engine/city/osm-city";
import { applyRoads, type RoadsData } from "../../engine/city/road-plan";
import { setTerrain } from "../../engine/city/terrain";
import { CityPhysics } from "../../engine/physics/city-physics";

type XZ = [number, number];
const data = JSON.parse(readFileSync(resolve(__dirname, "../../world/gamla-stan.json"), "utf8")) as CityData;
// the roads as planned, with their kerbs and railings (world/roads.json); PLAN=0 walks the town without them
if (process.env.PLAN !== "0") applyRoads(data, JSON.parse(readFileSync(resolve(__dirname, "../../world/roads.json"), "utf8")) as RoadsData);
const SPEED = +(process.env.SPEED ?? 1.7);
const DT = 1 / 60;
const ONLY = process.env.ONLY;
// the walker's capsule and controller (actors/walker.ts)
const HEIGHT = 1.76;
const RADIUS = 0.28;

function inside([x, z]: XZ, ring: XZ[]) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

void (async () => {
  await RAPIER.init();
  const T = setTerrain(data);
  const physics = new CityPhysics(RAPIER, data);
  const world = physics.world;
  // a collider with no body: moved by hand, the controller asks the (static) world about it
  const col = world.createCollider(RAPIER.ColliderDesc.capsule(HEIGHT / 2 - RADIUS, RADIUS).setTranslation(0, 50, 0));
  const c = world.createCharacterController(0.02);
  c.setUp({ x: 0, y: 1, z: 0 });
  c.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
  c.setMinSlopeSlideAngle((30 * Math.PI) / 180);
  c.enableAutostep(0.5, 0.2, false);
  c.enableSnapToGround(0.35);
  c.setSlideEnabled(true);

  const routes: { name: string; path: XZ[] }[] = [];
  for (const st of data.streets) {
    if (ONLY && st.name !== ONLY) continue;
    const label = `${st.name ?? "-"} #${st.id} ${st.kind}${st.bridge ? " bridge" : ""}${st.steps ? " steps" : ""}`;
    routes.push({ name: label, path: st.points }, { name: `${label} (back)`, path: [...st.points].reverse() });
    if (!st.bridge) continue;
    const pts = st.points;
    for (const [end, next] of [
      [pts[0]!, pts[1]!],
      [pts.at(-1)!, pts.at(-2)!],
    ] as [XZ, XZ][]) {
      const l = Math.hypot(next[0] - end[0], next[1] - end[1]) || 1;
      const u: XZ = [(next[0] - end[0]) / l, (next[1] - end[1]) / l];
      const from: XZ = [end[0] - u[0] * 8, end[1] - u[1] * 8];
      if (data.islands.some((i) => inside(from, i.outline))) routes.push({ name: `onto ${label} from the land`, path: [from, end, [end[0] + u[0] * Math.min(6, l), end[1] + u[1] * Math.min(6, l)]] });
    }
  }

  const fails: string[] = [];
  let deepest = 0;
  for (const { name, path } of routes) {
    const pos = { x: path[0]![0], y: T.at(path[0]![0], path[0]![1]) + 0.05, z: path[0]![1] };
    col.setTranslation({ x: pos.x, y: pos.y + HEIGHT / 2, z: pos.z });
    let vy = 0;
    let grounded = false;
    let target = 1;
    let t = 0;
    let lastProgress = 0;
    let best = Infinity;
    let fell = false;
    while (target < path.length && t < 900) {
      const [tx, tz] = path[target]!;
      const d = Math.hypot(tx - pos.x, tz - pos.z);
      if (d < 0.6) {
        target++;
        best = Infinity;
        lastProgress = t;
        continue;
      }
      if (d < best - 0.05) {
        best = d;
        lastProgress = t;
      }
      if (t - lastProgress > 3) break;
      // gravity only in the air: standing, snap-to-ground holds him (as actors/walker.ts `move`)
      if (!grounded || vy > 0) vy -= 20 * DT;
      else vy = 0;
      c.computeColliderMovement(col, { x: ((tx - pos.x) / d) * SPEED * DT, y: vy * DT, z: ((tz - pos.z) / d) * SPEED * DT });
      const m = c.computedMovement();
      pos.x += m.x;
      pos.y += m.y;
      pos.z += m.z;
      grounded = c.computedGrounded();
      if (grounded) {
        if (vy < 0) vy = 0;
        deepest = Math.min(deepest, pos.y - T.at(pos.x, pos.z));
      }
      if (pos.y < -1) {
        fell = true;
        break;
      }
      col.setTranslation({ x: pos.x, y: pos.y + HEIGHT / 2, z: pos.z });
      t += DT;
    }
    if (target < path.length) fails.push(`${name}: ${fell ? "in the water" : "stuck"} at (${pos.x.toFixed(1)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(1)}), leg ${target} of ${path.length - 1}`);
  }
  console.log(`[walk] ${routes.length - fails.length} of ${routes.length} routes walked at ${SPEED} m/s (${physics.stats.colliders} colliders); feet at most ${(-deepest * 100).toFixed(0)} cm under the drawn surface`);
  for (const f of fails) console.log(`  ${f}`);
})();
