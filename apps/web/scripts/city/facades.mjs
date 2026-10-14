/**
 * `pnpm city:facades` — the drawn façade pieces (scripts/city/texgen.mjs) into
 * one atlas the city lays on its walls: public/engine/tex/facades.ktx2 and
 * facades.json (each piece's rectangle in the atlas and its size in metres).
 *
 * Shopfronts are cropped to their woodwork and go in as they are. Portals were
 * drawn on chroma-key green: the green becomes transparency and the green
 * spill on the stone's edges is taken back out. Every cell is inset and its
 * border pixels copied outwards, so mipmaps never bleed one piece into the next.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const web = resolve(import.meta.dirname, "../..");
const src = resolve(web, "assets-src/generated/tex");
const out = resolve(web, "public/engine/tex");
mkdirSync(out, { recursive: true });

const SIZE = 2048;
const GUTTER = 8;
// what each kind is in the atlas and on the wall
const KINDS = {
  shop: { cell: [512, 384], metres: [4.4, 3.3] },
  portal: { cell: [384, 512], metres: [3.0, 4.0] },
};

/** Green to transparency, and the green spill on what remains pulled back to its neighbours. */
async function keyed(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const green = g - Math.max(r, b);
    const t = Math.min(1, Math.max(0, (green - 40) / 80));
    data[i + 3] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
    if (green > 0) data[i + 1] = Math.max(r, b);
  }
  // cut to the stone: the portal stands on the bottom of its cell
  return sharp(await sharp(data, { raw: info }).trim().png().toBuffer());
}

const files = readdirSync(src).filter((f) => f.endsWith(".png") && !f.startsWith("_")).sort();
const layout = {};
const composites = [];
let x = 0;
let y = 0;
let rowH = 0;
let kindBefore = "";
for (const f of files) {
  const name = f.replace(/\.png$/, "");
  const kind = name.split("_")[0];
  const spec = KINDS[kind];
  if (!spec) continue;
  const [w, h] = spec.cell;
  // each kind starts a new row; a row wraps at the atlas edge
  if ((kindBefore && kind !== kindBefore) || x + w > SIZE) {
    x = 0;
    y += rowH;
    rowH = 0;
  }
  kindBefore = kind;
  const img = kind === "portal" ? await keyed(resolve(src, f)) : sharp(resolve(src, f)).ensureAlpha();
  const input = await img
    .resize(w - 2 * GUTTER, h - 2 * GUTTER, kind === "portal" ? { fit: "contain", position: "bottom", background: { r: 0, g: 0, b: 0, alpha: 0 } } : { fit: "fill" })
    .extend({ top: GUTTER, bottom: GUTTER, left: GUTTER, right: GUTTER, extendWith: "copy" })
    .png()
    .toBuffer();
  composites.push({ input, left: x, top: y });
  // uv: u across, v down from the atlas's top row (KTX2 is not flipped), the gutter left out
  layout[name] = {
    kind,
    uv: [(x + GUTTER) / SIZE, (y + GUTTER) / SIZE, (x + w - GUTTER) / SIZE, (y + h - GUTTER) / SIZE],
    metres: spec.metres,
  };
  x += w;
  rowH = Math.max(rowH, h);
}
if (y + rowH > SIZE) throw new Error("façade atlas overflows");

const png = resolve(src, "_atlas.png");
await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite(composites)
  .png()
  .toFile(png);
execFileSync("basisu", ["-ktx2", "-uastc", "-uastc_level", "2", "-srgb", "-mipmap", "-mip_srgb", "-file", png, "-output_file", resolve(out, "facades.ktx2")], { stdio: "pipe" });
writeFileSync(
  resolve(out, "facades.json"),
  JSON.stringify({ source: "Drawn by Google Gemini (gemini-3-pro-image), scripts/city/texgen.mjs", pieces: layout }, null, 2) + "\n",
);
console.log(`[facades] ${Object.keys(layout).length} pieces → public/engine/tex/facades.ktx2`);
