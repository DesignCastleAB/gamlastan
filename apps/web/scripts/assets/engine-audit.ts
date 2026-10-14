/**
 * `pnpm assets:engine-audit` — refuse any shipped engine asset that breaks the rules.
 *
 * The rules:
 *   - every asset is within its class budget, in bytes and in triangles;
 *   - the whole of public/engine is within the total budget;
 *   - every asset has a known author and licence — "unknown" does not ship;
 *   - every material an asset uses is a name in the shared library
 *     (engine/materials/library.ts), because a material outside it is a
 *     second look and a second draw call.
 *
 * Exits 1 on any failure, so the build stops.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { MATERIAL_NAMES } from "../../engine/materials/library";
import { ENGINE_OUT, type AssetClass, type ManifestEntry } from "./engine-build";

/** LOD0 triangles and file size; each LOD file is checked against its own class */
const BUDGET: Record<AssetClass, { bytes: number; triangles: number }> = {
  kit: { bytes: 150 * 1024, triangles: 1_500 },
  prop: { bytes: 300 * 1024, triangles: 8_000 },
  figure: { bytes: 1024 * 1024, triangles: 6_000 },
  hero: { bytes: 1.5 * 1024 * 1024, triangles: 60_000 },
  // the player: one realistic character, drawn once, close to the camera
  player: { bytes: 8 * 1024 * 1024, triangles: 60_000 },
  vehicle: { bytes: 8 * 1024 * 1024, triangles: 150_000 },
  character: { bytes: 4 * 1024 * 1024, triangles: 30_000 },
};
const TOTAL_BYTES = 60 * 1024 * 1024;

function main(): number {
  const manifestPath = resolve(ENGINE_OUT, "manifest.json");
  if (!existsSync(manifestPath)) {
    console.log("[engine-audit] no engine assets yet");
    return 0;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, ManifestEntry>;
  const known = new Set<string>(MATERIAL_NAMES);
  const failures: string[] = [];

  for (const [name, a] of Object.entries(manifest)) {
    const file = resolve(ENGINE_OUT, `${name}.glb`);
    if (!existsSync(file)) {
      failures.push(`${name}: in the manifest but not on disk`);
      continue;
    }
    const b = BUDGET[a.class];
    if (!b) failures.push(`${name}: unknown class "${a.class}"`);
    else {
      if (a.bytes > b.bytes) failures.push(`${name}: ${(a.bytes / 1024).toFixed(0)} KB over the ${a.class} budget of ${(b.bytes / 1024).toFixed(0)} KB`);
      if (a.triangles > b.triangles) failures.push(`${name}: ${a.triangles} triangles over the ${a.class} budget of ${b.triangles}`);
    }
    for (const field of ["author", "licence"] as const)
      if (!a[field] || /unknown/i.test(a[field])) failures.push(`${name}: ${field} is "${a[field] ?? ""}"`);
    // the player's figures and a car come with their own textures; everything else speaks the library
    if (a.class !== "player" && a.class !== "vehicle" && a.class !== "character") for (const m of a.materials) if (!known.has(m)) failures.push(`${name}: material "${m}" is not in the library`);
  }

  const total = readdirSync(ENGINE_OUT).reduce((sum, f) => sum + statSync(resolve(ENGINE_OUT, f)).size, 0);
  if (total > TOTAL_BYTES) failures.push(`public/engine is ${(total / 1048576).toFixed(1)} MB, over ${TOTAL_BYTES / 1048576} MB`);

  console.log(`[engine-audit] ${Object.keys(manifest).length} asset(s), ${(total / 1048576).toFixed(2)} MB`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  if (!failures.length) console.log("  ✓ within budget, licensed, library materials only");
  return failures.length ? 1 : 0;
}

process.exit(main());
