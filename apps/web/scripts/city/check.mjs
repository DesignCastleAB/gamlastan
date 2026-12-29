/**
 * `pnpm city:check [id …] [--json]` — what each area has, and what it still lacks.
 *
 * Reads world/areas.json, what has been fetched (assets-src/) and the last
 * build's report (assets-src/osm/build-report.json), and says of every area:
 *
 * - NEEDED: what stops it being built or played at all;
 * - FOR GAMLA STAN'S QUALITY: what it is built without, and so falls short in.
 *
 * Each line says what to give or run to close it. This is the list to put to
 * whoever asked for the area. Exits 1 while anything NEEDED is open.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { elevationFile, envKey, loadAreas, rawFile, roadsFile, web } from "./areas.mjs";

/** the engine's close water is a 2600 m square on the origin, its far plane 2400 m out (engine/render/water.ts, sky.ts) */
const REACH = 1250;
/** the world is one file, built in one go when the page opens */
const MAX_BYTES = 3_000_000;
const MAX_BUILDINGS = 2500;

export function checkAreas(ids = []) {
  const { areas } = loadAreas();
  const reportFile = resolve(web, "assets-src/osm/build-report.json");
  const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")) : null;
  const heroes = new Set([...readFileSync(resolve(web, "scripts/city/heroes.mjs"), "utf8").matchAll(/\{ id: (\d+),/g)].map((m) => +m[1]));
  const first = areas[0];
  const out = [];
  for (const a of areas) {
    if (ids.length && !ids.includes(a.id)) continue;
    const needed = [];
    const quality = [];
    const [s, w, n, e] = a.bbox;
    const km2 = (((n - s) * 110.574 * (e - w) * 111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180)) || 0).toFixed(2);
    const r = report?.areas.find((x) => x.id === a.id);

    // an area kept as the world file has it needs no raw data here
    if (!existsSync(rawFile(a.id)) && !r?.keptAsBuilt) needed.push({ what: "Its map data has not been fetched.", give: `Run \`pnpm --filter web city:fetch ${a.id}\` (needs the network: the public Overpass servers).` });
    else if (!r) needed.push({ what: "It has not been built since it was added.", give: "Run `pnpm --filter web city:build`." });
    if (r) {
      if (!r.land) needed.push({ what: "No land was found for it, so nothing of it is built.", give: a.land.islands ? `Check the island names (${a.land.islands.join(", ")}) against OpenStreetMap, or set \`land\` to { "mainland": true }.` : "Check the box: it may lie wholly over water." });
      else if (!r.buildings && !r.streets) needed.push({ what: "Its land is empty: no building or street of it was kept.", give: "Check the box against the map." });
      if (r.land && !r.reachedByRoad) needed.push({ what: `No street or bridge joins it to ${first.name}: it cannot be driven or walked to.`, give: "Widen its box to take in the bridge or street between them, or add the area that lies between." });

      // the ground
      if (r.ground.source === "flat") quality.push({ what: "No ground heights: its land is built level, at the quay.", give: 'Either put GOOGLE_MAPS_API_KEY (Elevation API enabled) in apps/web/.env, set its `ground` to { "source": "google" } and run `pnpm --filter web city:heights`; or pin heights by hand on its named streets and squares, as scripts/city/ground/gamla-stan.json does.' });
      else if (r.ground.source === "google" && !existsSync(elevationFile(a.id))) quality.push({ what: "Its heights are to come from Google, and have not been fetched: its land is built level.", give: envKey("GOOGLE_MAPS_API_KEY") ? "Run `pnpm --filter web city:heights`, then `city:build`." : "Put GOOGLE_MAPS_API_KEY (Elevation API enabled) in apps/web/.env, then run `pnpm --filter web city:heights` and `city:build`." });
      else if (r.ground.nodes && r.ground.pinned / r.ground.nodes < 0.01) quality.push({ what: "Almost none of its ground has a height given: it is built nearly level.", give: "Give it more heights (see `ground` in scripts/city/areas.mjs)." });

      // the roads: areas kept as built have theirs in world/roads.json already
      if (r.carRoads && !r.keptAsBuilt && !existsSync(roadsFile(a.id))) quality.push({ what: "Its roads' lanes, crossings and signals have not been fetched: its streets are plain asphalt ribbons, without kerbs or markings.", give: `Run \`pnpm --filter web city:fetch ${a.id} --roads\`, then \`pnpm --filter web city:roads\`.` });

      // the houses
      if (r.heightsGuessed !== null && r.wholeBuildings && r.heightsGuessed / r.wholeBuildings > 0.3) quality.push({ what: `${r.heightsGuessed} of its ${r.wholeBuildings} buildings have no height or storey count in OpenStreetMap: they are built as five storeys, Gamla Stan's own guess.`, give: "Say how tall the area's houses usually are, or map the heights in OpenStreetMap and fetch again." });
      const plain = (r.landmarks ?? []).filter((l) => !heroes.has(l.id));
      if (plain.length) quality.push({ what: `${plain.length} of its known buildings have no façade of their own and wear the common kit: ${plain.slice(0, 10).map((l) => l.name).join(", ")}${plain.length > 10 ? " …" : ""}.`, give: "For each one worth it: which front, and what it looks like — an entry in scripts/city/heroes.mjs and a description in scripts/city/texgen.mjs (drawing them needs GEMINI_API_KEY in apps/web/.env)." });
      if (a !== first) quality.push({ what: "Its houses are dressed from Gamla Stan's kit — plastered 17th- and 18th-century fronts — and its shop streets are not known (the engine lists Gamla Stan's by name).", give: "Say what the area is built of (period, materials) and which streets trade; a district of another age needs a kit of its own (blender/kit, engine/city/facade-kit.ts)." });
      for (const line of r.notes) quality.push({ what: line[0].toUpperCase() + line.slice(1) + ".", give: "Look at the place on the map; a box drawn a little wider or narrower often settles it." });
    }
    out.push({ id: a.id, name: a.name, km2: +km2, built: r ? { buildings: r.buildings, streets: r.streets, carRoads: r.carRoads, bridges: r.bridges, trees: r.trees, groundTop: r.ground.top } : null, needed, quality });
  }
  const world = [];
  if (report) {
    if (report.world.reach > REACH) world.push({ what: `The land now runs ${report.world.reach} m from Stortorget; the engine's detailed water and its view reach about ${REACH} m.`, give: "The water (engine/render/water.ts SIZE) and the camera's far plane (engine/render/sky.ts) must be widened before the edge is played." });
    if (report.world.bytes > MAX_BYTES || report.world.buildings > MAX_BUILDINGS) world.push({ what: `The world is ${(report.world.bytes / 1e6).toFixed(1)} MB with ${report.world.buildings} buildings, loaded and built in one piece when the page opens.`, give: "Past this size it needs loading in pieces round the player, which the engine does not do yet." });
  }
  return { areas: out, world, ok: out.every((a) => !a.needed.length) };
}

export function printCheck(res) {
  for (const a of res.areas) {
    console.log(`\n${a.name} (${a.id}) — ${a.km2} km²`);
    if (a.built) console.log(`  built: ${a.built.buildings} buildings, ${a.built.streets} streets (${a.built.carRoads} car roads, ${a.built.bridges} bridges), ${a.built.trees} trees, ground to ${a.built.groundTop.toFixed(1)} m`);
    if (a.needed.length) console.log("  MISSING — needed before it can be played:");
    for (const m of a.needed) console.log(`    ✗ ${m.what}\n      → ${m.give}`);
    if (a.quality.length) console.log("  MISSING — for Gamla Stan's quality:");
    for (const m of a.quality) console.log(`    • ${m.what}\n      → ${m.give}`);
    if (!a.needed.length && !a.quality.length) console.log("  nothing missing");
  }
  if (res.world.length) console.log("\nThe world as a whole:");
  for (const m of res.world) console.log(`    • ${m.what}\n      → ${m.give}`);
  console.log("");
}

if (import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const res = checkAreas(args.filter((a) => !a.startsWith("--")));
  if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
  else printCheck(res);
  process.exit(res.ok ? 0 : 1);
}
