/**
 * The areas the world is made of (world/areas.json), for the city scripts.
 *
 * An area is a piece of the real map: a box of latitude and longitude, how its
 * land is found in OpenStreetMap, where its ground heights come from and how
 * its car roads are told from its lanes. Gamla Stan is the first; `pnpm
 * city:extend` adds the next (scripts/city/extend.mjs).
 *
 *   id      a slug: the raw data is assets-src/osm/<id>.json
 *   name    as a person would say it
 *   bbox    [south, west, north, east], degrees
 *   land    { islands: [names] }  the OpenStreetMap islands of those names (cut to the box where one runs past it)
 *           { mainland: true }    the box itself, less the sea and the lakes
 *   ground  { source: "pins", file }   heights pinned on named streets and squares (scripts/city/ground/*.json)
 *           { source: "google" }       Google's Elevation API, sampled by `pnpm city:heights` (needs GOOGLE_MAPS_API_KEY)
 *           { source: "flat" }         no heights: the land lies level at the quay
 *   roads   { rule: "tags" }           car roads by OpenStreetMap's own tags (the default)
 *           { rule: "named", names }   the classified roads, and the unclassified ones of these names
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const web = resolve(import.meta.dirname, "../..");
export const AREAS_FILE = resolve(web, "world/areas.json");
export const rawFile = (id) => resolve(web, `assets-src/osm/${id}.json`);
export const roadsFile = (id) => resolve(web, `assets-src/osm/${id}.roads.json`);
export const elevationFile = (id) => resolve(web, `assets-src/elevation/${id}.json`);

/** What is wrong with an area's entry, as sentences; empty when it is sound. */
export function areaProblems(a) {
  const out = [];
  if (!a || typeof a !== "object") return ["not an object"];
  if (typeof a.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(a.id)) out.push("`id` must be a slug: lower-case letters, digits and hyphens");
  if (typeof a.name !== "string" || !a.name.trim()) out.push("`name` is missing");
  const b = a.bbox;
  if (!Array.isArray(b) || b.length !== 4 || b.some((n) => typeof n !== "number" || !Number.isFinite(n))) out.push("`bbox` must be [south, west, north, east] in degrees");
  else {
    if (!(b[0] < b[2] && b[1] < b[3])) out.push("`bbox` is inside out: south must be under north and west under east");
    if (b[0] < -85 || b[2] > 85 || b[1] < -180 || b[3] > 180) out.push("`bbox` is off the map");
  }
  const land = a.land;
  if (!land || !(land.mainland === true || (Array.isArray(land.islands) && land.islands.length && land.islands.every((n) => typeof n === "string")))) out.push("`land` must be { islands: [names] } or { mainland: true }");
  const g = a.ground;
  if (g && !["pins", "google", "flat"].includes(g.source)) out.push("`ground.source` must be pins, google or flat");
  if (g?.source === "pins" && typeof g.file !== "string") out.push("`ground.file` is missing for the pins");
  const r = a.roads;
  if (r && !["tags", "named"].includes(r.rule)) out.push("`roads.rule` must be tags or named");
  return out;
}

export function loadAreas() {
  const cfg = JSON.parse(readFileSync(AREAS_FILE, "utf8"));
  if (!cfg.origin || typeof cfg.origin.lat !== "number" || typeof cfg.origin.lon !== "number") throw new Error("world/areas.json: `origin` must be { lat, lon }");
  if (!Array.isArray(cfg.areas) || !cfg.areas.length) throw new Error("world/areas.json: no areas");
  const seen = new Set();
  for (const a of cfg.areas) {
    const bad = areaProblems(a);
    if (bad.length) throw new Error(`world/areas.json: area ${a?.id ?? "?"}: ${bad.join("; ")}`);
    if (seen.has(a.id)) throw new Error(`world/areas.json: two areas are called ${a.id}`);
    seen.add(a.id);
  }
  return cfg;
}

export function saveAreas(cfg) {
  writeFileSync(AREAS_FILE, JSON.stringify(cfg, null, 2) + "\n");
}

/** `KEY=value` from apps/web/.env (never committed), or the process's own environment. */
export function envKey(name) {
  if (process.env[name]) return process.env[name];
  const file = resolve(web, ".env");
  if (!existsSync(file)) return undefined;
  return readFileSync(file, "utf8").match(new RegExp(`^${name}=["']?([^"'\\s]+)`, "m"))?.[1];
}

const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

/**
 * Ask Overpass. The public servers are shared and often busy (429, 504, or a
 * 200 whose body is an error page): each is tried in turn, and the round again
 * after a wait, a few times over.
 */
export async function overpass(query, { rounds = 5, log = console.log } = {}) {
  for (let round = 0; round < rounds; round++) {
    for (const url of SERVERS) {
      const host = new URL(url).host;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "GamlaStan/1.0 (open-source city game)" },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(240_000),
        });
        const text = await res.text();
        if (res.ok && text.trimStart().startsWith("{")) {
          const json = JSON.parse(text);
          // a query that ran out of time or memory still answers 200, with a remark and what it had
          if (json.remark && /error/i.test(json.remark)) {
            log(`[osm] ${host}: ${json.remark.slice(0, 120)}`);
            continue;
          }
          log(`[osm] from ${host}`);
          return json;
        }
        log(`[osm] ${host}: ${res.ok ? "busy" : res.status}`);
      } catch (e) {
        log(`[osm] ${host}: ${e.cause?.code ?? e.message}`);
      }
    }
    if (round < rounds - 1) {
      const wait = 20 * (round + 1);
      log(`[osm] no server answered; again in ${wait} s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  throw new Error("no Overpass server answered: they are shared and sometimes busy — try again in a few minutes");
}
