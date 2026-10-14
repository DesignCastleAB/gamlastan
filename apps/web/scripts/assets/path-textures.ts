/**
 * Pull the road scan's maps out of the pack and into public/textures/path.
 *
 * The path ribbons are generated geometry, so what this asset is useful for is
 * its surface, not its mesh: a 22 MB diffuse of real worn road, resized to
 * something a browser should download.
 */
import sharp from "sharp";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const src = resolve(root, "assets-src/incoming/path/textures");
const out = resolve(root, "public/textures/path");

const MAPS: { from: string; to: string; size: number; grey?: boolean }[] = [
  { from: "endoftheroad_diffuse.jpeg", to: "diffuse.jpg", size: 1024 },
  { from: "endoftheroad_normal.jpeg", to: "normal.jpg", size: 1024 },
  { from: "endoftheroad_AO.jpeg", to: "ao.jpg", size: 512, grey: true },
];

async function main() {
  mkdirSync(out, { recursive: true });
  for (const m of MAPS) {
    let pipe = sharp(resolve(src, m.from)).resize(m.size, m.size, { fit: "fill" });
    if (m.grey) pipe = pipe.greyscale();
    const buf = await pipe.jpeg({ quality: 88 }).toBuffer();
    const { width, height } = await sharp(buf).metadata();
    await sharp(buf).toFile(resolve(out, m.to));
    console.log(`[path] ${m.to.padEnd(12)} ${width}x${height}  ${(buf.byteLength / 1024).toFixed(0)} KB`);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
