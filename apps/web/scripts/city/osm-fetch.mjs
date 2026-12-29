/**
 * `pnpm city:fetch [id …]` — the areas of world/areas.json from OpenStreetMap, raw.
 *
 * Asks the Overpass API once per area for every building, street, square, quay
 * and water edge in its box, the islands that touch it and the trees mapped in
 * it, and writes the answer to assets-src/osm/<id>.json. With ids, only those
 * areas; `--missing` only the ones not fetched yet; `--roads` only what the
 * roads' plan needs (assets-src/osm/<id>.roads.json, `pnpm city:roads`). `scripts/city/osm-build.ts`
 * turns them into the engine's city.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 — the attribution goes on screen.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadAreas, overpass, rawFile, roadsFile } from "./areas.mjs";

/** The whole of one area in one question. Islands are asked for a little past the box, whole. */
export function areaQuery([s, w, n, e]) {
  const bbox = `${s},${w},${n},${e}`;
  const wide = `${s - 0.003},${w - 0.004},${n + 0.002},${e + 0.005}`;
  return `[out:json][timeout:180];
(
  way["building"](${bbox});
  relation["building"](${bbox});
  way["building:part"](${bbox});
  way["highway"](${bbox});
  way["area:highway"](${bbox});
  way["place"="square"](${bbox});
  way["natural"="water"](${bbox});
  relation["natural"="water"](${bbox});
  way["natural"="coastline"](${bbox});
  way["man_made"~"quay|pier"](${bbox});
  way["landuse"](${bbox});
  way["leisure"~"park|garden"](${bbox});
  way["bridge"](${bbox});
  relation["place"~"island|islet"](${wide});
  way["place"~"island|islet"](${wide});
  node["natural"="tree"](${bbox});
  way["natural"="tree_row"](${bbox});
);
out geom;`;
}

export async function fetchArea(area) {
  const json = await overpass(areaQuery(area.bbox));
  mkdirSync(dirname(rawFile(area.id)), { recursive: true });
  writeFileSync(rawFile(area.id), JSON.stringify(json));
  const count = (f) => json.elements.filter(f).length;
  console.log(
    `[osm] ${area.id}: ${json.elements.length} elements — ${count((e) => e.tags?.building)} buildings, ${count((e) => e.tags?.highway)} streets, ` +
      `${count((e) => /island|islet/.test(e.tags?.place ?? ""))} islands, ${count((e) => e.tags?.natural === "water" || e.tags?.natural === "coastline")} water, ${count((e) => e.tags?.natural === "tree")} trees`,
  );
  return json;
}

/** What the roads' plan is read from (scripts/city/roads.ts): the ways' tags, and what stands or is painted on them. */
export function roadQuery([s, w, n, e]) {
  const bbox = `${s},${w},${n},${e}`;
  return `[out:json][timeout:120];
way["highway"](${bbox});
out tags;
(
  node["highway"~"^(crossing|traffic_signals|give_way|stop|bus_stop)$"](${bbox});
  node["barrier"="bollard"](${bbox});
  node["amenity"~"^(bench|waste_basket|bicycle_parking)$"](${bbox});
);
out;`;
}

export async function fetchRoads(area) {
  const json = await overpass(roadQuery(area.bbox));
  mkdirSync(dirname(roadsFile(area.id)), { recursive: true });
  writeFileSync(roadsFile(area.id), JSON.stringify(json));
  console.log(`[osm] ${area.id}: the roads' plan — ${json.elements.filter((e) => e.type === "way").length} ways, ${json.elements.filter((e) => e.type === "node").length} crossings, signals, signs and seats`);
}

if (import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const missing = args.includes("--missing");
  const roads = args.includes("--roads");
  const ids = args.filter((a) => !a.startsWith("--"));
  const { areas } = loadAreas();
  for (const id of ids) if (!areas.some((a) => a.id === id)) throw new Error(`no area ${id} in world/areas.json (there: ${areas.map((a) => a.id).join(", ")})`);
  const todo = areas.filter((a) => (ids.length ? ids.includes(a.id) : true) && !(missing && existsSync((roads ? roadsFile : rawFile)(a.id))));
  for (const [i, area] of todo.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 5000)); // the servers ask for a pause between questions
    await (roads ? fetchRoads(area) : fetchArea(area));
  }
}
