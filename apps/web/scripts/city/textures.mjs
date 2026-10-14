/**
 * `pnpm city:textures` — the city's surfaces, from photo-scanned CC0 materials.
 *
 * Takes the ambientCG sets in assets-src/textures/<Id>/ (1K JPG) and writes
 * public/engine/tex/<role>_{color,normal,rough}.ktx2 with `basisu`: colour as
 * ETC1S in sRGB, normal and roughness as UASTC in linear. The roles are what
 * the city's materials ask for (engine/city/materials.ts).
 *
 * Every set is CC0 1.0 (https://ambientcg.com, https://docs.ambientcg.com/license/).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const web = resolve(import.meta.dirname, "../..");
const SETS = {
  plaster: "PaintedPlaster017",
  cobble: "PavingStones141",
  tile: "RoofingTiles014B",
  metal: "Metal046B",
  copper: "Metal032",
  brick: "Bricks102",
  stone: "PavingStones128",
  wood: "Planks023A",
};
const out = resolve(web, "public/engine/tex");
mkdirSync(out, { recursive: true });
const manifest = {};
for (const [role, id] of Object.entries(SETS)) {
  const dir = resolve(web, "assets-src/textures", id);
  const src = (map) => resolve(dir, `${id}_1K-JPG_${map}.jpg`);
  const jobs = [
    ["color", src("Color"), ["-etc1s", "-srgb", "-q", "220", "-mipmap", "-mip_srgb"]],
    ["normal", src("NormalGL"), ["-uastc", "-uastc_level", "2", "-linear", "-normal_map", "-mipmap", "-mip_linear"]],
    ["rough", src("Roughness"), ["-uastc", "-uastc_level", "1", "-linear", "-mipmap", "-mip_linear"]],
  ];
  for (const [map, file, args] of jobs) {
    if (!existsSync(file)) {
      console.log(`[tex] ${role}: no ${map} in ${id}`);
      continue;
    }
    execFileSync("basisu", ["-ktx2", ...args, "-file", file, "-output_file", resolve(out, `${role}_${map}.ktx2`)], { stdio: "pipe" });
  }
  manifest[role] = { source: `ambientCG ${id}`, licence: "CC0 1.0", url: `https://ambientcg.com/view?id=${id}` };
  console.log(`[tex] ${role} ← ${id}`);
}
writeFileSync(resolve(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
