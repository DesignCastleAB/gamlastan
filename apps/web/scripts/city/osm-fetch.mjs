/**
 * `node scripts/city/osm-fetch.mjs` — Gamla Stan from OpenStreetMap, raw.
 *
 * Asks the Overpass API once for every building, street, square, quay and
 * water edge on Stadsholmen and its neighbours (Riddarholmen, Helgeandsholmen,
 * Strömsborg) and writes the answer to assets-src/osm/gamla-stan.json.
 * `scripts/city/osm-build.ts` turns that into the engine's city.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 — the attribution goes on screen.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const bbox = "59.3180,18.0590,59.3300,18.0800";
const q = `[out:json][timeout:120];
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
);
out geom;`;

// the public Overpass servers are shared and sometimes busy; try each in turn
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
let json = null;
for (const url of SERVERS) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "GamlaStan/1.0 (open-source city game)" },
      body: new URLSearchParams({ data: q }),
      signal: AbortSignal.timeout(150_000),
    });
    if (res.ok) {
      json = await res.json();
      console.log(`[osm] from ${new URL(url).host}`);
      break;
    }
    console.log(`[osm] ${new URL(url).host}: ${res.status}`);
  } catch (e) {
    console.log(`[osm] ${new URL(url).host}: ${e.message}`);
  }
}
if (!json) throw new Error("no Overpass server answered");
const dir = resolve(import.meta.dirname, "../../assets-src/osm");
mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "gamla-stan.json"), JSON.stringify(json));
const count = (f) => json.elements.filter(f).length;
console.log(`[osm] ${json.elements.length} elements: ${count((e) => e.tags?.building)} buildings, ${count((e) => e.tags?.highway)} streets, ${count((e) => e.tags?.natural === "water" || e.tags?.natural === "coastline")} water`);
