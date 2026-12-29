/**
 * `pnpm city:extend -- <what>` — add an area to the world, build it, and say what it lacks.
 *
 *   pnpm --filter web city:extend -- --place "Skeppsholmen"
 *   pnpm --filter web city:extend -- --name "Södra Norrmalm" --bbox 59.3285,18.058,59.3345,18.076
 *   pnpm --filter web city:extend -- --remove skeppsholmen
 *
 *   --place <name>     a place OpenStreetMap knows by that name near the world: an island gives
 *                      its own land and box, a district its box
 *   --bbox s,w,n,e     the box, in degrees (south, west, north, east); with it, --name
 *   --name <name>      what to call the area (default: the place)
 *   --id <slug>        its id (default: from the name)
 *   --islands "A,B"    its land is these OpenStreetMap islands (cut to the box)
 *   --mainland         its land is the box less the water (the default for a box)
 *   --ground <source>  google | flat (default: google when GOOGLE_MAPS_API_KEY is set, else flat)
 *   --roads <rule>     tags (default: car roads as OpenStreetMap tags them) | named
 *   --dry-run          say what would be added, change nothing
 *   --no-build         add and fetch, leave the build
 *   --no-fetch         use the raw data already in assets-src/osm/<id>.json
 *
 * The area is written to world/areas.json, its map data fetched (osm-fetch.mjs), its heights
 * too if Google is asked (ground-fetch.mjs), the world rebuilt with it (osm-build.ts) and
 * checked (check.mjs). The areas already built are kept exactly as the world file has them:
 * only the new one is made. The check's list — what is NEEDED, and what is missing FOR GAMLA STAN'S
 * QUALITY — is what to ask of whoever wanted the area: the command builds what it can and
 * reports the rest; it does not guess.
 *
 * The roads are OpenStreetMap's own, with the lanes, crossings and signals it maps (city:roads): every street, bridge and flight of steps where it really
 * runs and as wide as it is mapped, the car roads asphalt and the rest setts. The check says
 * whether the new area can be reached by road from the old.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { areaProblems, elevationFile, envKey, loadAreas, overpass, rawFile, roadsFile, saveAreas, web } from "./areas.mjs";
import { checkAreas, printCheck } from "./check.mjs";
import { fetchGround } from "./ground-fetch.mjs";
import { fetchArea, fetchRoads } from "./osm-fetch.mjs";

const argv = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};
const slug = (s) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ø/g, "o").replace(/æ/g, "ae").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Stop, saying what is wanted of the asker. */
function ask(lines) {
  console.error("\nTo extend the map I still need:\n" + lines.map((l) => `  ✗ ${l}`).join("\n") + "\n");
  process.exit(2);
}

const cfg = loadAreas();

if (opt("remove")) {
  const id = opt("remove");
  const i = cfg.areas.findIndex((a) => a.id === id);
  if (i < 0) ask([`an area to remove that exists: there is no "${id}" (there: ${cfg.areas.map((a) => a.id).join(", ")})`]);
  if (i === 0) ask([`another area to remove: ${id} is the first, the one the world's origin and the others' roads are measured from`]);
  cfg.areas.splice(i, 1);
  saveAreas(cfg);
  for (const f of [rawFile(id), elevationFile(id), roadsFile(id)]) if (existsSync(f)) rmSync(f);
  console.log(`[extend] ${id} removed from world/areas.json; run \`pnpm --filter web city:build\`, then \`city:roads\`, to rebuild the world without it`);
  process.exit(0);
}

const place = opt("place");
let name = opt("name") ?? place;
let bbox = opt("bbox")?.split(",").map((n) => parseFloat(n));
let land = opt("islands") ? { islands: opt("islands").split(",").map((s) => s.trim()).filter(Boolean) } : flag("mainland") ? { mainland: true } : undefined;

if (!place && !bbox) {
  ask([
    'where: a place OpenStreetMap knows by name (`--place "Skeppsholmen"`), or a box in degrees (`--bbox south,west,north,east`) with a name for it (`--name "…"`)',
  ]);
}
if (bbox && !name) ask(['what to call the area (`--name "…"`)']);

// a place by name: where it is, and whether it is an island
if (place && !bbox) {
  const { lat, lon } = cfg.origin;
  const q = `[out:json][timeout:60];
(
  nwr["name"=${JSON.stringify(place)}]["place"](around:30000,${lat},${lon});
  relation["name"=${JSON.stringify(place)}]["boundary"="administrative"](around:30000,${lat},${lon});
);
out tags bb;`;
  let found;
  try {
    found = (await overpass(q, { rounds: 3 })).elements;
  } catch (e) {
    ask([`the box of "${place}" (\`--bbox south,west,north,east\`): I could not look the name up — ${e.message}`]);
  }
  const island = found.find((e) => /^(island|islet)$/.test(e.tags?.place ?? "") && e.bounds);
  const sized = island ?? found.find((e) => e.bounds);
  if (!sized) {
    ask([
      found.length
        ? `the box of "${place}" (\`--bbox south,west,north,east\`): OpenStreetMap has it only as a point (${found[0].tags.place ?? "a place"}), with no outline`
        : `a name OpenStreetMap knows, or a box (\`--bbox south,west,north,east\`): nothing called "${place}" is mapped as a place within 30 km of the world`,
    ]);
  }
  // a margin, so the bridges and quays that land on it are in the box
  const b = sized.bounds;
  bbox = [+(b.minlat - 0.0012).toFixed(5), +(b.minlon - 0.002).toFixed(5), +(b.maxlat + 0.0012).toFixed(5), +(b.maxlon + 0.002).toFixed(5)];
  if (island && !land) land = { islands: [place] };
  console.log(`[extend] "${place}" is ${island ? "an island" : `a ${sized.tags.place ?? "district"}`} in OpenStreetMap: box ${bbox.join(", ")}`);
}

const keyed = !!envKey("GOOGLE_MAPS_API_KEY");
const ground = opt("ground") ?? (keyed ? "google" : "flat");
const area = {
  id: opt("id") ?? slug(name),
  name,
  bbox,
  land: land ?? { mainland: true },
  ground: { source: ground },
  roads: { rule: opt("roads") ?? "tags" },
};

const wrong = areaProblems(area);
if (area.ground.source === "pins") wrong.push("`--ground pins` is set up by hand: write the pins file, then add `ground` to the area in world/areas.json");
if (area.roads.rule === "named") wrong.push("`--roads named` needs the names: add `roads.names` to the area in world/areas.json after adding it");
if (cfg.areas.some((a) => a.id === area.id)) wrong.push(`another id: there is an area "${area.id}" already (\`--id\`, or \`--remove ${area.id}\` first)`);
if (!wrong.length) {
  const [s, w, n, e] = bbox;
  const km2 = (n - s) * 110.574 * (e - w) * 111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180);
  if (km2 > 4) wrong.push(`a smaller box: ${km2.toFixed(1)} km² is more than the engine can hold in one piece (Gamla Stan is 1.6 km² of box, 0.4 of land) — add it as several areas, each under 4 km²`);
}
if (wrong.length) ask(wrong);

console.log(`[extend] ${flag("dry-run") ? "would add" : "adding"} ${JSON.stringify(area)}`);
if (flag("dry-run")) process.exit(0);

cfg.areas.push(area);
saveAreas(cfg);

try {
  if (!(flag("no-fetch") && existsSync(rawFile(area.id)))) await fetchArea(area);
} catch (e) {
  console.error(`[extend] ${e.message}`);
  console.error(`[extend] ${area.id} is in world/areas.json; when the servers answer, run \`pnpm --filter web city:fetch ${area.id}\` and \`city:build\``);
  printCheck(checkAreas([area.id]));
  process.exit(1);
}
if (area.ground.source === "google") {
  try {
    await fetchGround(area, envKey("GOOGLE_MAPS_API_KEY") ?? "");
  } catch (e) {
    console.error(`[extend] heights: ${e.message}`);
  }
}
// how its roads are laid out: lanes, crossings, signals (scripts/city/roads.ts); without it they are plain ribbons
try {
  if (!(flag("no-fetch") && existsSync(roadsFile(area.id)))) await fetchRoads(area);
} catch (e) {
  console.error(`[extend] road plan: ${e.message}`);
  console.error(`[extend] run \`pnpm --filter web city:fetch ${area.id} --roads\` and \`pnpm --filter web city:roads\` when the servers answer`);
}
if (!flag("no-build")) {
  const built = spawnSync("pnpm", ["exec", "tsx", "scripts/city/osm-build.ts", "--keep-built"], { cwd: web, stdio: "inherit", env: { ...process.env, NODE_NO_WARNINGS: "1" } });
  if (built.status !== 0) {
    console.error(`[extend] the build failed with ${area.id} in it; \`pnpm --filter web city:extend -- --remove ${area.id}\` takes it out again`);
    process.exit(1);
  }
}
if (!flag("no-build") && existsSync(roadsFile(area.id))) spawnSync("pnpm", ["exec", "tsx", "scripts/city/roads.ts"], { cwd: web, stdio: "inherit", env: { ...process.env, NODE_NO_WARNINGS: "1" } });
const res = checkAreas([area.id]);
printCheck(res);
process.exit(res.ok ? 0 : 1);
