/**
 * `pnpm city:trees` — the linden's crown: two drawn leaf clusters
 * (scripts/city/texgen.mjs, `foliage_*`, on magenta) keyed to transparency,
 * the magenta spill taken out of the leaf edges, and packed side by side into
 * public/engine/tex/foliage.ktx2 (UASTC, alpha). The bark goes through
 * scripts/city/ground.mjs with the ground sets.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import sharp from "sharp";

const web = resolve(import.meta.dirname, "../..");
const src = resolve(web, "assets-src/generated/tex");
const CELL = 1024;
// where in each drawing the cluster is (fractions of the image): the first came with a house beside it
const CLUSTERS = [
  ["foliage_linden", { left: 0, top: 0, width: 0.64, height: 1 }],
  ["foliage_linden_b", { left: 0, top: 0, width: 1, height: 1 }],
];

async function keyed(file, crop) {
  const meta = await sharp(file).metadata();
  const region = {
    left: Math.round(crop.left * meta.width),
    top: Math.round(crop.top * meta.height),
    width: Math.round(crop.width * meta.width),
    height: Math.round(crop.height * meta.height),
  };
  const { data, info } = await sharp(file).extract(region).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const magenta = Math.min(r, b) - g;
    const t = Math.min(1, Math.max(0, (magenta - 30) / 70));
    data[i + 3] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
    // spill: a leaf's edge picks up pink; hold red and blue to what green allows
    if (magenta > 0) {
      data[i] = Math.min(r, g + 12);
      data[i + 2] = Math.min(b, g);
    }
  }
  return sharp(await sharp(data, { raw: info }).trim().png().toBuffer());
}

const composites = [];
for (const [k, [name, crop]] of CLUSTERS.entries()) {
  const img = await keyed(resolve(src, `${name}.png`), crop);
  const input = await img.resize(CELL - 16, CELL - 16, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).extend({ top: 8, bottom: 8, left: 8, right: 8, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  composites.push({ input, left: k * CELL, top: 0 });
}
const png = resolve(src, "_foliage.png");
await sharp({ create: { width: CELL * 2, height: CELL, channels: 4, background: { r: 40, g: 60, b: 30, alpha: 0 } } }).composite(composites).png().toFile(png);
execFileSync("basisu", ["-ktx2", "-uastc", "-uastc_level", "2", "-srgb", "-mipmap", "-mip_srgb", "-file", png, "-output_file", resolve(web, "public/engine/tex/foliage.ktx2")], { stdio: "pipe" });
console.log("[trees] foliage.ktx2");
