/**
 * `pnpm city:ground` — the drawn ground surfaces (scripts/city/texgen.mjs,
 * `ground_*`) into tiling PBR sets beside the scanned ones:
 * public/engine/tex/<role>_gen_{color,normal,rough}.ktx2.
 *
 * A drawn image does not tile, so it is made to: the image is laid over a copy
 * of itself shifted by half, and near its borders the copy shows through — the
 * copy's middle is continuous across the original's edges. Relief comes from
 * the picture: the joints are dark and the stones light, so a blurred
 * brightness is a height, its slope the normal, and the joints read rougher
 * than the worn stone tops.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const web = resolve(import.meta.dirname, "../..");
const src = resolve(web, "assets-src/generated/tex");
const out = resolve(web, "public/engine/tex");
mkdirSync(out, { recursive: true });

const N = 1024;
const BAND = 0.12; // the share of the tile, at each border, where the shifted copy takes over
const SETS = { ground_cobble: "cobble_gen", ground_slab: "stone_gen", ground_quay: "quay_gen", bark_linden: "bark_gen", ground_grass: "grass_gen", ground_bed: "bed_gen", ground_asphalt: "asphalt_gen" };

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

for (const [name, role] of Object.entries(SETS)) {
  const { data: img } = await sharp(resolve(src, `${name}.png`)).resize(N, N).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const col = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      // how near a border this texel is: 1 on the edge, 0 inside the band
      const ex = 1 - smooth(0, BAND, Math.min(x, N - 1 - x) / N);
      const ey = 1 - smooth(0, BAND, Math.min(y, N - 1 - y) / N);
      const w = Math.max(ex, ey);
      const i = (y * N + x) * 3;
      const j = (((y + N / 2) % N) * N + ((x + N / 2) % N)) * 3;
      for (let c = 0; c < 3; c++) col[i + c] = Math.round(img[i + c] * (1 - w) + img[j + c] * w);
    }

  // height: brightness, blurred a little so the normal follows stones and joints rather than grain
  const lum = Buffer.alloc(N * N);
  for (let p = 0; p < N * N; p++) lum[p] = Math.round(col[p * 3] * 0.3 + col[p * 3 + 1] * 0.55 + col[p * 3 + 2] * 0.15);
  const h = await sharp(lum, { raw: { width: N, height: N, channels: 1 } }).blur(1.6).raw().toBuffer();
  let lo = 255;
  let hi = 0;
  for (const v of h) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const H = (x, y) => (h[((y + N) % N) * N + ((x + N) % N)] - lo) / Math.max(1, hi - lo);
  const nor = Buffer.alloc(N * N * 3);
  const rough = Buffer.alloc(N * N);
  const STRENGTH = 5;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * STRENGTH;
      const dy = (H(x, y + 1) - H(x, y - 1)) * STRENGTH;
      const l = Math.hypot(dx, dy, 1);
      const p = y * N + x;
      // OpenGL convention (+y up in the image), as the scanned sets
      nor[p * 3] = Math.round(((-dx / l) * 0.5 + 0.5) * 255);
      nor[p * 3 + 1] = Math.round(((dy / l) * 0.5 + 0.5) * 255);
      nor[p * 3 + 2] = Math.round(((1 / l) * 0.5 + 0.5) * 255);
      // joints rough, worn tops smoother
      rough[p] = Math.round((0.95 - H(x, y) * 0.35) * 255);
    }

  const png = (buf, ch, file) => sharp(buf, { raw: { width: N, height: N, channels: ch } }).png().toFile(resolve(src, file));
  await png(col, 3, `_${role}_color.png`);
  await png(nor, 3, `_${role}_normal.png`);
  await png(rough, 1, `_${role}_rough.png`);
  const enc = (file, args, dest) => execFileSync("basisu", ["-ktx2", ...args, "-file", resolve(src, file), "-output_file", resolve(out, dest)], { stdio: "pipe" });
  enc(`_${role}_color.png`, ["-etc1s", "-srgb", "-q", "220", "-mipmap", "-mip_srgb"], `${role}_color.ktx2`);
  enc(`_${role}_normal.png`, ["-uastc", "-uastc_level", "2", "-linear", "-normal_map", "-mipmap", "-mip_linear"], `${role}_normal.ktx2`);
  enc(`_${role}_rough.png`, ["-uastc", "-uastc_level", "1", "-linear", "-mipmap", "-mip_linear"], `${role}_rough.ktx2`);
  console.log(`[ground] ${name} → ${role}`);
}
