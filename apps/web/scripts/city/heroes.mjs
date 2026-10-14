/**
 * `pnpm city:heroes` — the famous buildings' own façades (the `hero_*` pieces
 * scripts/city/texgen.mjs draws) into one atlas the city lays over their
 * street walls: public/engine/tex/heroes.ktx2, and heroes.json — each piece's
 * rectangle in the atlas and its size in metres, and each face: which
 * building (its OpenStreetMap id in world/gamla-stan.json), which run of its
 * outline's edges, and what covers it (engine/city/heroes.ts builds them).
 *
 * A face is one piece stretched along the run, from the foot of the wall to
 * the top of its cornice; or, on the palace's long fronts, a repeating strip
 * of bays with a centrepiece at a given point. Pieces drawn standing on
 * chroma-key green (the tall, narrow fronts) are cropped to the façade.
 *
 * The atlas's alpha is the night: the drawn windows are found (darker and
 * greyer than the wall round them), and about a third of them, the same ones
 * every night, are marked to glow warm after dark.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const web = resolve(import.meta.dirname, "../..");
const src = resolve(web, "assets-src/generated/tex");
const out = resolve(web, "public/engine/tex");
mkdirSync(out, { recursive: true });

const SIZE = 4096;
const GUTTER = 8;

/**
 * The pieces: their size on the wall in metres (as texgen was told), whether they were drawn on green,
 * how much sharper than the rest they are packed (the fronts on Stortorget are seen closest), and whether
 * the drawing left a margin of sky or blank paper round the façade to cut away (`border`).
 */
const PIECES = {
  hero_borshuset: { metres: [50, 22], sharp: 1.2 },
  hero_schantzska: { metres: [7.4, 17.5], tall: true, sharp: 1.5 },
  hero_seyfridtzska: { metres: [6.7, 14.3], tall: true, sharp: 1.5 },
  hero_grillska: { metres: [12, 17.5], sharp: 1.3, border: true },
  hero_riddarhuset: { metres: [58, 25] },
  hero_bondeska: { metres: [33, 18] },
  hero_wrangelska: { metres: [41, 21], border: true },
  hero_stenbockska: { metres: [39, 16] },
  hero_gamla_riksdagshuset: { metres: [49, 27] },
  hero_riddarholmskyrkan: { metres: [30, 17] },
  hero_norstedtshuset: { metres: [32, 21.5] },
  hero_petersenska: { metres: [23.5, 13] },
  hero_oxenstierna: { metres: [16.5, 11] },
  hero_storkyrkan_tower: { metres: [16.6, 44], tall: true },
  hero_storkyrkan_n: { metres: [33, 20.5] },
  hero_tyska_tower: { metres: [11.3, 41.5], tall: true },
  hero_tessinska: { metres: [19.6, 17] },
  hero_slott_n: { metres: [55, 31] },
  hero_slott_s: { metres: [55, 31] },
  hero_slott_bays: { metres: [17.5, 31], border: true },
  hero_reisen: { metres: [22, 20.7], border: true },
  hero_sjofartshuset: { metres: [24, 14.3], border: true },
  hero_sutthoffska: { metres: [8.1, 22.5], tall: true },
};

/**
 * The faces. `edges`: the first and last edge of the building's outline the face runs over, in the
 * outline's own order (edge i joins vertex i to i + 1). `piece` alone is stretched over the run; with
 * `bays` the bays repeat along it and the piece, if any, stands at its own width centred on `centre`.
 */
const FACES = [
  // Stortorget
  { id: 255059, name: "Börshuset", edges: [0, 6], piece: "hero_borshuset" },
  { id: 406181935, name: "Schantzska huset", edges: [1, 2], piece: "hero_schantzska" },
  { id: 406181936, name: "Seyfridtzska huset", edges: [0, 1], piece: "hero_seyfridtzska" },
  { id: 170139121, name: "Grillska huset", edges: [3, 4], piece: "hero_grillska" },
  // Riddarhustorget and Riddarholmen
  { id: 1552913405, name: "Riddarhuset, garden front", edges: [3, 4], piece: "hero_riddarhuset" },
  { id: 1552913405, name: "Riddarhuset, north front", edges: [0, 0], piece: "hero_riddarhuset" },
  { id: 1552269849, name: "Bondeska palatset", edges: [1, 1], piece: "hero_bondeska" },
  { id: 1551171346, name: "Wrangelska palatset", edges: [26, 30], piece: "hero_wrangelska" },
  { id: 1552909498, name: "Stenbockska palatset", edges: [5, 6], piece: "hero_stenbockska" },
  { id: 139295, name: "Gamla riksdagshuset", edges: [0, 1], piece: "hero_gamla_riksdagshuset" },
  { id: 1551022340, name: "Riddarholmskyrkan", edges: [11, 11], piece: "hero_riddarholmskyrkan" },
  { id: 1552909465, name: "Norstedtshuset", edges: [18, 18], piece: "hero_norstedtshuset" },
  // the lanes and Munkbron
  { id: 229849, name: "Petersenska huset", edges: [0, 1], piece: "hero_petersenska" },
  { id: 170363224, name: "Axel Oxenstiernas palats", edges: [1, 2], piece: "hero_oxenstierna" },
  // the churches
  { id: 164754297, name: "Storkyrkan, west tower", edges: [3, 4], piece: "hero_storkyrkan_tower" },
  { id: 1551038616, name: "Storkyrkan, north side", edges: [0, 0], bays: "hero_storkyrkan_n" },
  // the tower is the same on every side: the one drawing on all four (its outline: 0–1, 2, 4, 5; 3 is a jog)
  { id: 362583468, name: "Tyska kyrkan, tower", edges: [4, 4], piece: "hero_tyska_tower" },
  { id: 362583468, name: "Tyska kyrkan, tower, west", edges: [5, 5], piece: "hero_tyska_tower" },
  { id: 362583468, name: "Tyska kyrkan, tower, east", edges: [2, 2], piece: "hero_tyska_tower" },
  { id: 362583468, name: "Tyska kyrkan, tower, south", edges: [0, 1], piece: "hero_tyska_tower" },
  // Slottsbacken and the palace
  { id: 1552270089, name: "Tessinska palatset", edges: [1, 2], piece: "hero_tessinska" },
  { id: 34394, name: "Stockholms slott, north front (Lejonbacken)", edges: [4, 20], piece: "hero_slott_n", bays: "hero_slott_bays", centre: [12, -252] },
  { id: 34394, name: "Stockholms slott, south front (Slottsbacken)", edges: [34, 35], piece: "hero_slott_s", bays: "hero_slott_bays", centre: [68.6, -130.3] },
  { id: 34394, name: "Stockholms slott, east front (Logården)", edges: [27, 27], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, north-east wing", edges: [26, 26], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, south-east wing", edges: [28, 28], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, south-east wing on Slottsbacken", edges: [32, 32], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, west wing on Högvaktsterrassen", edges: [44, 44], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, west wing's end", edges: [1, 3], bays: "hero_slott_bays" },
  { id: 34394, name: "Stockholms slott, outer courtyard", edges: [39, 40], bays: "hero_slott_bays" },
  // Skeppsbron
  { id: 1097511245, name: "Hotel Reisen", edges: [2, 2], piece: "hero_reisen" },
  { id: 166840408, name: "Sjöfartshuset", edges: [1, 2], piece: "hero_sjofartshuset" },
  { id: 169754204, name: "Sutthoffska palatset", edges: [1, 2], piece: "hero_sutthoffska" },
];

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A piece drawn on green, cropped to the façade: every column and row with any real share of green is
 * margin, and what green is left spilled on the façade's edges is pulled back to its neighbours.
 */
async function cropped(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const green = (i) => data[i + 1] - Math.max(data[i], data[i + 2]) > 50;
  const colGreen = (x, y0, y1) => {
    let n = 0;
    for (let y = y0; y < y1; y++) if (green((y * w + x) * 3)) n++;
    return n / (y1 - y0);
  };
  const rowGreen = (y, x0, x1) => {
    let n = 0;
    for (let x = x0; x < x1; x++) if (green((y * w + x) * 3)) n++;
    return n / (x1 - x0);
  };
  // the sides first, judged over the middle half of the height (a cornice may overhang), then top and bottom
  let x0 = 0, x1 = w, y0 = 0, y1 = h;
  while (x0 < w / 2 && colGreen(x0, h >> 2, (3 * h) >> 2) > 0.02) x0++;
  while (x1 > x0 + 1 && colGreen(x1 - 1, h >> 2, (3 * h) >> 2) > 0.02) x1--;
  while (y0 < h / 4 && rowGreen(y0, x0, x1) > 0.02) y0++;
  while (y1 > h - h / 4 && rowGreen(y1 - 1, x0, x1) > 0.02) y1--;
  const shave = Math.round((x1 - x0) * 0.01);
  x0 += shave;
  x1 -= shave;
  if (y1 < h) y1 -= shave;
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i += 3) if (out[i + 1] > Math.max(out[i], out[i + 2])) out[i + 1] = Math.max(out[i], out[i + 2]);
  console.log(`[heroes] ${file.split("/").pop()}: cut ${x0} ${w - x1} ${y0} ${h - y1} px (left right top bottom)`);
  return sharp(out, { raw: { width: w, height: h, channels: 3 } }).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 });
}

/** A piece with a margin round it — sky, white paper, a black frame — cut to the façade inside it. */
async function bordered(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const blank = (i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return (mn > 222 && mx - mn < 30) || mx < 60 || g - Math.max(r, b) > 60;
  };
  const col = (x) => {
    let n = 0;
    for (let y = 0; y < h; y++) if (blank((y * w + x) * 3)) n++;
    return n / h > 0.8;
  };
  const row = (y) => {
    let n = 0;
    for (let x = 0; x < w; x++) if (blank((y * w + x) * 3)) n++;
    return n / w > 0.8;
  };
  // no more than an eighth off any side: a pale façade is not a margin
  let x0 = 0, x1 = w, y0 = 0, y1 = h;
  while (x0 < w / 8 && col(x0)) x0++;
  while (x1 > w - w / 8 && col(x1 - 1)) x1--;
  while (y0 < h / 8 && row(y0)) y0++;
  while (y1 > h - h / 8 && row(y1 - 1)) y1--;
  const shave = 3;
  if (x0) x0 += shave;
  if (x1 < w) x1 -= shave;
  if (y0) y0 += shave;
  if (y1 < h) y1 -= shave;
  console.log(`[heroes] ${file.split("/").pop()}: cut ${x0} ${w - x1} ${y0} ${h - y1} px (left right top bottom)`);
  return sharp(file).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 });
}

/**
 * The windows that are lit at night, as alpha: a pixel is glass when it is darker and greyer than
 * the wall round it; the glass falls into panes and windows (connected patches), and a patch the
 * size of a window is lit or not by a hash of where it is, about one in three.
 */
function nightMask(rgb, w, h, pxPerM, seed) {
  const lum = new Float32Array(w * h);
  const sat = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgb[i * 4] / 255, g = rgb[i * 4 + 1] / 255, b = rgb[i * 4 + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    lum[i] = 0.3 * r + 0.55 * g + 0.15 * b;
    sat[i] = mx > 0.02 ? (mx - mn) / mx : 0;
  }
  // the wall round a point: a box blur a metre and a half across, twice
  const blur = (inp, rad) => {
    const tmp = new Float32Array(w * h);
    const res = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      let s = 0;
      for (let x = -rad; x <= rad; x++) s += inp[y * w + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[y * w + x] = s / (2 * rad + 1);
        s += inp[y * w + Math.min(w - 1, x + rad + 1)] - inp[y * w + Math.max(0, x - rad)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -rad; y <= rad; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        res[y * w + x] = s / (2 * rad + 1);
        s += tmp[Math.min(h - 1, y + rad + 1) * w + x] - tmp[Math.max(0, y - rad) * w + x];
      }
    }
    return res;
  };
  const rad = Math.max(2, Math.round(pxPerM * 0.75));
  const wall = blur(blur(lum, rad), rad);
  const glass = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d = (wall[i] - lum[i]) / Math.max(wall[i], 0.05);
    glass[i] = smooth(0.12, 0.32, d) * (1 - smooth(0.3, 0.55, sat[i]));
  }
  // patches of glass: flood fill, then keep those the size of a window and light one in three
  const label = new Int32Array(w * h).fill(-1);
  const alpha = new Uint8Array(w * h);
  const stack = [];
  const minPx = 0.25 * pxPerM * pxPerM;
  const maxPx = 9 * pxPerM * pxPerM;
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i] >= 0 || glass[i] < 0.5) continue;
    const members = [];
    stack.push(i);
    label[i] = n;
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    while (stack.length) {
      const j = stack.pop();
      members.push(j);
      const x = j % w, y = (j - x) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const k of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1])
        if (k >= 0 && label[k] < 0 && glass[k] >= 0.5) {
          label[k] = n;
          stack.push(k);
        }
    }
    n++;
    const bw = (x1 - x0 + 1) / pxPerM, bh = (y1 - y0 + 1) / pxPerM;
    // a window: not a speck, not a whole dark arcade or roof, not a long line of shadow under a cornice
    if (members.length < minPx || members.length > maxPx || bw > 4 || bh > 5 || bw / bh > 3) continue;
    const cx = (x0 + x1) / 2 / pxPerM, cy = (y0 + y1) / 2 / pxPerM;
    const r = Math.sin(Math.floor(cx / 1.5) * 12.9898 + Math.floor(cy / 2.5) * 78.233 + seed) * 43758.5453;
    if (r - Math.floor(r) > 0.36) continue;
    for (const j of members) alpha[j] = Math.round(255 * glass[j]);
  }
  // soften the edges a little, so the glow does not stair-step
  const soft = blur(Float32Array.from(alpha, (v) => v / 255), 1);
  return Uint8Array.from(soft, (v) => Math.round(Math.min(1, v * 1.4) * 255));
}

// the cell each piece gets: the same pixels per metre everywhere (times its `sharp`), as many as fit
const names = Object.keys(PIECES);
const want = (k) => names.map((name) => {
  const { metres: [w, h], sharp: s = 1 } = PIECES[name];
  return { name, w: Math.round(w * k * s) + 2 * GUTTER, h: Math.round(h * k * s) + 2 * GUTTER };
});
/** Shelves, tallest first; null when they do not fit. */
function pack(cells) {
  const sorted = [...cells].sort((a, b) => b.h - a.h);
  const at = new Map();
  let x = 0, y = 0, rowH = 0;
  for (const c of sorted) {
    if (c.w > SIZE) return null;
    if (x + c.w > SIZE) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    if (y + c.h > SIZE) return null;
    at.set(c.name, { ...c, x, y });
    x += c.w;
    rowH = Math.max(rowH, c.h);
  }
  return at;
}
let lo = 1, hi = 200, layout = null;
while (hi - lo > 0.05) {
  const k = (lo + hi) / 2;
  const p = pack(want(k));
  if (p) {
    lo = k;
    layout = p;
  } else hi = k;
}
console.log(`[heroes] ${lo.toFixed(1)} px per metre`);

// the atlas is written pixel by pixel: sharp's compositing would drop the colour wherever the alpha
// (the night's windows, not transparency) is zero
const atlas = new Uint8Array(SIZE * SIZE * 4);
const pieces = {};
for (const [name, c] of layout) {
  const spec = PIECES[name];
  const file = resolve(src, `${name}.png`);
  const img = spec.tall ? await cropped(file) : spec.border ? await bordered(file) : sharp(file);
  const w = c.w - 2 * GUTTER, h = c.h - 2 * GUTTER;
  const { data } = await img.resize(w, h, { fit: "fill" }).removeAlpha().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = nightMask(data, w, h, w / spec.metres[0], names.indexOf(name) * 7.31);
  // the cell, its border pixels copied out into the gutter so mipmaps never bleed one piece into the next
  for (let y = 0; y < c.h; y++) {
    const sy = Math.min(h - 1, Math.max(0, y - GUTTER));
    for (let x = 0; x < c.w; x++) {
      const sx = Math.min(w - 1, Math.max(0, x - GUTTER));
      const i = (sy * w + sx) * 4;
      const o = ((c.y + y) * SIZE + c.x + x) * 4;
      atlas[o] = data[i];
      atlas[o + 1] = data[i + 1];
      atlas[o + 2] = data[i + 2];
      atlas[o + 3] = alpha[sy * w + sx];
    }
  }
  // uv: u across, v down from the atlas's top row (KTX2 is not flipped), the gutter left out
  pieces[name] = {
    uv: [(c.x + GUTTER) / SIZE, (c.y + GUTTER) / SIZE, (c.x + c.w - GUTTER) / SIZE, (c.y + c.h - GUTTER) / SIZE],
    metres: spec.metres,
  };
}

const png = resolve(src, "_heroes.png");
await sharp(atlas, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png().toFile(png);
// ETC1S at its best quality: a 4096² UASTC atlas would be 10 MB; this is under 3, and a façade seen
// from across a square keeps its windows
execFileSync("basisu", ["-ktx2", "-q", "255", "-comp_level", "2", "-srgb", "-mipmap", "-mip_srgb", "-file", png, "-output_file", resolve(out, "heroes.ktx2")], { stdio: "pipe" });
writeFileSync(
  resolve(out, "heroes.json"),
  JSON.stringify(
    {
      source: "Drawn by Google Gemini (gemini-3-pro-image) after the real buildings, scripts/city/texgen.mjs; packed by scripts/city/heroes.mjs",
      pieces: Object.fromEntries(Object.entries(pieces).sort(([a], [b]) => a.localeCompare(b))),
      faces: FACES,
    },
    null,
    2,
  ) + "\n",
);
console.log(`[heroes] ${Object.keys(pieces).length} pieces, ${FACES.length} faces → public/engine/tex/heroes.ktx2`);
