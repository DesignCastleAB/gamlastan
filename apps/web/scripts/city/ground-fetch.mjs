/**
 * `pnpm city:heights [id …]` — the ground heights of the areas that ask Google for them.
 *
 * For every area of world/areas.json whose `ground.source` is `google` (or the
 * ids given), samples Google's Elevation API on a 16 m grid over the area's box
 * and writes assets-src/elevation/<id>.json; `pnpm city:build` pins the ground
 * to those heights. GOOGLE_MAPS_API_KEY is read from apps/web/.env (never
 * committed) or the environment; the key needs the Elevation API enabled.
 *
 * Google's terms for this data are Google's (Maps Platform Terms of Service):
 * read what they allow of storing and republishing it before a world built from
 * it is published.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { elevationFile, envKey, loadAreas } from "./areas.mjs";

const STEP = 16; // metres between samples: the build's ground is a 4 m grid, filled in between
const PER_REQUEST = 256; // the API takes 512 points, and a URL of 16 k characters

export async function fetchGround(area, key) {
  const [s, w, n, e] = area.bbox;
  const dLat = STEP / 110_574;
  const dLon = STEP / (111_320 * Math.cos(((s + n) / 2) * (Math.PI / 180)));
  const points = [];
  for (let lat = s; lat <= n + 1e-9; lat += dLat) for (let lon = w; lon <= e + 1e-9; lon += dLon) points.push([+lat.toFixed(6), +lon.toFixed(6)]);
  if (points.length > 60_000) throw new Error(`${area.id}: ${points.length} samples is more than one run should ask for — split the area`);
  const samples = [];
  for (let i = 0; i < points.length; i += PER_REQUEST) {
    const batch = points.slice(i, i + PER_REQUEST);
    const url = `https://maps.googleapis.com/maps/api/elevation/json?locations=${batch.map((p) => p.join(",")).join("%7C")}&key=${encodeURIComponent(key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status !== "OK") throw new Error(`the Elevation API said ${json.status ?? res.status}${json.error_message ? `: ${json.error_message}` : ""}`);
    json.results.forEach((r, k) => samples.push([batch[k][0], batch[k][1], +r.elevation.toFixed(2)]));
  }
  mkdirSync(dirname(elevationFile(area.id)), { recursive: true });
  writeFileSync(elevationFile(area.id), JSON.stringify({ source: "Google Maps Platform, Elevation API", step: STEP, fetched: new Date().toISOString(), samples }));
  const hs = samples.map((p) => p[2]);
  console.log(`[ground] ${area.id}: ${samples.length} heights, ${Math.min(...hs).toFixed(1)}–${Math.max(...hs).toFixed(1)} m`);
}

if (import.meta.filename === process.argv[1]) {
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const { areas } = loadAreas();
  const todo = areas.filter((a) => (ids.length ? ids.includes(a.id) : a.ground?.source === "google"));
  if (!todo.length) {
    console.log("[ground] no area asks Google for its heights (world/areas.json: ground.source = google)");
    process.exit(0);
  }
  const key = envKey("GOOGLE_MAPS_API_KEY");
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY is not set: put it in apps/web/.env (the Elevation API must be enabled for it)");
  for (const a of todo) await fetchGround(a, key);
}
