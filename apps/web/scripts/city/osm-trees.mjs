/**
 * `node scripts/city/osm-trees.mjs` — every tree OpenStreetMap knows in Gamla
 * Stan (natural=tree, and the rows of natural=tree_row): the lindens of
 * Slottsbacken, Mynttorget, the Riddarhuset garden. The city plants its
 * trees on these spots. Writes assets-src/osm/trees.json.
 * Data © OpenStreetMap contributors, ODbL 1.0.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const bbox = "59.3180,18.0590,59.3300,18.0800";
const q = `[out:json][timeout:60];
(
  node["natural"="tree"](${bbox});
  way["natural"="tree_row"](${bbox});
);
out geom;`;
for (const url of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "GamlaStan/1.0 (open-source city game)" }, body: new URLSearchParams({ data: q }) }).catch(() => null);
  if (!res?.ok) {
    console.log(`[osm] ${new URL(url).host}: ${res?.status ?? "no answer"}`);
    continue;
  }
  const json = await res.json();
  writeFileSync(resolve(import.meta.dirname, "../../assets-src/osm/trees.json"), JSON.stringify(json));
  const nodes = json.elements.filter((e) => e.type === "node").length;
  console.log(`[osm] ${nodes} trees, ${json.elements.length - nodes} tree rows`);
  process.exit(0);
}
throw new Error("no Overpass server answered");
