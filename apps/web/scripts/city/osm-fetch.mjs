/**
 * `pnpm city:fetch [id …]` — the areas of world/areas.json from OpenStreetMap, raw.
 *
 * Asks the Overpass API once per area for every building, street, square, quay
 * and water edge in its box, the islands that touch it and the trees mapped in
 * it, and writes the answer to assets-src/osm/<id>.json. With ids, only those
 * areas; `--missing` only the ones not fetched yet. `scripts/city/osm-build.ts`
 * turns them into the engine's city.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 — the attribution goes on screen.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadAreas, overpass, rawFile } from "./areas.mjs";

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

if (import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const missing = args.includes("--missing");
  const ids = args.filter((a) => !a.startsWith("--"));
  const { areas } = loadAreas();
  for (const id of ids) if (!areas.some((a) => a.id === id)) throw new Error(`no area ${id} in world/areas.json (there: ${areas.map((a) => a.id).join(", ")})`);
  const todo = areas.filter((a) => (ids.length ? ids.includes(a.id) : true) && !(missing && existsSync(rawFile(a.id))));
  for (const [i, area] of todo.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 5000)); // the servers ask for a pause between questions
    await fetchArea(area);
  }
}
