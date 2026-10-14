/**
 * `node scripts/city/osm-islands.mjs` — the outlines of the Gamla Stan islands
 * (Stadsholmen, Riddarholmen, Helgeandsholmen), which is where the city is cut.
 * Writes assets-src/osm/islands.json. Data © OpenStreetMap contributors, ODbL 1.0.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const q = `[out:json][timeout:60];
(
  relation["place"~"island|islet"]["name"~"^(Stadsholmen|Riddarholmen|Helgeandsholmen|Strömsborg)$"](59.315,18.055,59.332,18.085);
  way["place"~"island|islet"]["name"~"^(Stadsholmen|Riddarholmen|Helgeandsholmen|Strömsborg)$"](59.315,18.055,59.332,18.085);
);
out geom;`;
for (const url of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "GamlaStan/1.0 (open-source city game)" }, body: new URLSearchParams({ data: q }) }).catch(() => null);
  if (!res?.ok) {
    console.log(`[osm] ${new URL(url).host}: ${res?.status ?? "no answer"}`);
    continue;
  }
  const json = await res.json();
  writeFileSync(resolve(import.meta.dirname, "../../assets-src/osm/islands.json"), JSON.stringify(json));
  console.log(json.elements.map((e) => `${e.type} ${e.tags.name}: ${e.type === "way" ? e.geometry.length : (e.members ?? []).filter((m) => m.role === "outer").reduce((n, m) => n + (m.geometry?.length ?? 0), 0)} outline points`).join("\n"));
  process.exit(0);
}
throw new Error("no Overpass server answered");
