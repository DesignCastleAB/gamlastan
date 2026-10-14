#!/usr/bin/env node
/**
 * Façade pieces the photo-scanned CC0 library does not have — Gamla Stan
 * shopfronts, stone portals, doors — drawn by Google's Nano Banana Pro
 * (gemini-3-pro-image) as flat, evenly lit front elevations, ready to lay onto
 * the city's walls. Source images land in assets-src/generated/tex/; the
 * texture build compresses them like any other.
 *
 *   pnpm city:texgen                 every piece not yet drawn
 *   pnpm city:texgen shop_bakery     just these (redraws them)
 *
 * GEMINI_API_KEY is read from apps/web/.env. Every image carries Google's
 * invisible SynthID watermark.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(web, "assets-src/generated/tex");
mkdirSync(out, { recursive: true });

const env = readFileSync(resolve(web, ".env"), "utf8");
const key = env.match(/^GEMINI_API_KEY=["']?([^"'\s]+)/m)?.[1];
if (!key) throw new Error("GEMINI_API_KEY is not set in apps/web/.env");

const MODEL = "gemini-3-pro-image";

// what every piece shares: a texture, not a photograph of a street
const STYLE =
  "Straight-on orthographic front elevation, as a texture for a 3D game: perfectly flat and frontal, no perspective, " +
  "no vanishing lines, soft even overcast daylight, no cast shadows from outside, no people, no sky, no street, no text " +
  "outside the signs. The element fills the whole frame edge to edge. Photorealistic, high detail, 17th–18th century " +
  "Gamla Stan, Stockholm.";

// shopfronts: cropped to the woodwork so they sit on any wall; 4:3, about 4.4 × 3.3 m
const SHOP =
  "Crop exactly to the outer edge of the painted wooden shopfront surround: no plaster wall visible at the sides or top, " +
  "the bottom edge is the stone step. The shopfront is about 4.4 m wide and 3.3 m tall.";
// portals: drawn on chroma-key green so the build can cut the wall away; 3:4, about 3 × 4 m
const PORTAL =
  "The doorway is set into a perfectly flat, uniform, pure chroma-key green wall (#00FF00) with no texture, no shading and " +
  "no shadows, so it can be cut out; the green shows all round it. The doorway is about 3 m wide and 4 m tall and fills " +
  "most of the frame, standing on the bottom edge.";

// ground: tiling surfaces seen from straight above; the build makes them seamless (scripts/city/ground.mjs)
const GROUND =
  "Seen from directly above, camera pointing straight down, a perfectly flat top-down texture scan for a 3D game: soft even " +
  "overcast light with no direction, no cast shadows, no highlights, no vignette, no perspective, no objects, no leaves, no " +
  "people, no markings. The pattern is uniform across the whole frame, with no larger feature, so it can tile.";

// foliage: leaf clusters for a tree's crown cards, on magenta so the green survives the keying
const FOLIAGE =
  "Isolated on a perfectly flat, uniform, pure magenta background (#FF00FF) with no texture, no shading and no shadows, so it " +
  "can be cut out. Photographed straight on in soft even overcast daylight, sharp focus throughout, no depth of field, no " +
  "sky, no ground. The cluster fills most of the frame but does not touch its edges. Photorealistic botanical reference.";

// heroes: the famous buildings' own façades, each drawn as the real building's elevation and laid over its
// street wall (scripts/city/heroes.mjs says where). From the foot of the wall to the top of the main
// cornice — the city builds the roof — at the wall's own proportions.
const HERO_STYLE =
  "A rectified architectural elevation of the real building, as a photogrammetry façade scan for a 3D game: perfectly " +
  "flat and frontal, no perspective, no vanishing lines, every vertical line vertical and every storey level, soft even " +
  "overcast daylight, no cast shadows from outside, no people, no cars, no trees, no street lamps, no flags, no " +
  "scaffolding. Window glass dark with faint soft reflections, a few with pale curtains. Photorealistic, high detail, " +
  "true to the real building in Gamla Stan, Stockholm.";
/** a façade drawn edge to edge: the frame's sides are its corners, its bottom the pavement, its top the cornice */
const hero = (w, h, what) =>
  `${what}\n\nThe façade is ${w} m wide and ${h} m tall from the pavement to the top of its main cornice. It fills the ` +
  "whole frame edge to edge: the left and right edges of the frame are the building's corners, the bottom edge is the " +
  "foot of the wall at the pavement, the top edge is the top of the cornice under the eaves. No roof, no sky, no street, " +
  "no neighbouring buildings.";
/** a façade much taller than wide, drawn standing on chroma-key green so the build can crop to it */
const heroTall = (w, h, what) =>
  `${what}\n\nThe façade is ${w} m wide and ${h} m tall — ${(h / w).toFixed(1)} times as tall as it is wide — from the ` +
  "pavement to the top of its main cornice. It stands centred on the bottom edge of the frame, and its top edge is " +
  "exactly at the top edge of the frame: no roof, no sky, no street. Left and right of it the frame is a perfectly flat, " +
  "uniform, pure chroma-key green (#00FF00) with no texture and no shadows, so it can be cropped; no neighbouring " +
  "buildings.";
/** a strip of a long palace front that repeats: no centre, cut midway between window axes so it tiles */
const heroBays = (w, h, what) =>
  `${what}\n\nThe strip is ${w} m wide and ${h} m tall from the pavement to the top of the cornice and balustrade. It ` +
  "fills the whole frame; it is one uniform stretch of a much longer front with no centrepiece, no corner, and no " +
  "doorway, its left and right frame edges cut through the plain wall exactly midway between two window axes, so that " +
  "copies placed side by side join seamlessly. No roof, no sky, no street.";

const PIECES = {
  foliage_linden: [FOLIAGE, "1:1", "A dense rounded cluster of small-leaved linden (Tilia cordata) foliage on thin dark twigs: dozens of heart-shaped leaves, some overlapping, varied greens from deep to fresh with a few lighter backlit leaves."],
  foliage_linden_b: [FOLIAGE, "1:1", "A loose spray of linden (Tilia) leaves on a forked twig: heart-shaped leaves at varied angles, some seen edge-on, mid and dark greens, a little yellow-green at the tips, with gaps between the leaves."],
  bark_linden: ["Seen straight on, a perfectly flat texture scan for a 3D game: soft even overcast light, no shadows from outside, no perspective, no vignette. The pattern is uniform across the whole frame so it can tile.", "1:1", "The bark of an old linden tree: grey-brown, shallow interlacing vertical ridges and furrows, a few patches of pale green lichen. The frame covers 60 × 60 cm."],
  ground_grass: [GROUND.replace("no leaves, ", ""), "1:1", "A well-kept park lawn in Stockholm in early summer: dense short grass, varied greens with a few tiny clover leaves and daisies, slightly uneven, no bare soil, no paths. The frame covers 2 × 2 m."],
  ground_bed: [GROUND.replace("no leaves, ", ""), "1:1", "Only ground, seen straight down: dark moist soil with bark mulch, patches of low ivy, a few fallen linden leaves. No buildings, no walls, no windows, no edges, no stones, no sky. The frame covers 2 × 2 m."],
  ground_asphalt: [GROUND, "1:1", "Worn dark grey city asphalt of an old Stockholm quay road: fine black aggregate with lighter grey stones showing through, faint tyre polish, a few thin sealed cracks, no road markings, no manholes. The frame covers 2 × 2 m."],
  ground_cobble: [GROUND, "1:1", "Old Stockholm Gamla Stan street cobbles (kullersten): rounded, worn grey and pink-red granite setts about 12–16 cm across, laid tight in rough rows, dark sand and grit in the joints, some stones polished by feet. The frame covers 2 × 2 m, about fifteen stones across."],
  ground_slab: [GROUND, "1:1", "Worn grey granite paving slabs of an old Stockholm pavement: rectangular slabs about 60 × 90 cm in running bond, weathered, chipped edges, thin dark joints, subtle lichen spots. The frame covers 2.4 × 2.4 m."],
  ground_quay: [GROUND, "1:1", "The face of an old Stockholm quay wall, seen straight on: large dressed grey granite blocks about 1 m long and 50 cm tall laid in courses, rough-hewn faces, iron-stained streaks, thin mortar joints. The frame covers 2.4 × 2.4 m."],
  shop_bakery: [SHOP, "4:3", "A dark green painted wooden shopfront: a central glazed door with a transom, two display windows with small panes showing rye bread and cinnamon buns, a fascia board with gilded serif letters 'BAGERI'."],
  shop_cafe: [SHOP, "4:3", "A deep oxblood-red painted wooden shopfront of a small café: glazed door to one side, a wide multi-pane window with a lace half-curtain, warm light inside, a fascia board with cream serif letters 'KAFFE & KONDITORI'."],
  shop_antique: [SHOP, "4:3", "A black painted wooden shopfront of an antique shop: two display windows with brass lamps, silver and porcelain, a narrow panelled door, a fascia with gold letters 'ANTIKVARIAT'."],
  shop_books: [SHOP, "4:3", "A navy-blue painted wooden shopfront of an old bookshop: display windows stacked with old books, a glazed door with a brass handle, a fascia with gilded letters 'BOKHANDEL'."],
  shop_krog: [SHOP, "4:3", "A weathered dark brown timber front of an old cellar tavern: a heavy plank door with iron strap hinges, small leaded windows either side, a carved wooden board with painted letters 'KROG'."],
  shop_apotek: [SHOP, "4:3", "A historic pharmacy front in olive-green and gilt: carved pilasters, two arched display windows with glass apothecary jars, a glazed door, a fascia with gold letters 'APOTEK'."],
  shop_glass: [SHOP, "4:3", "A pale grey-blue painted wooden shopfront of a glass and craft shop: display windows with blown-glass vases and candlesticks, a glazed door, a fascia with dark letters 'GLAS & KONSTHANTVERK'."],
  shop_textile: [SHOP, "4:3", "A mustard-yellow painted wooden shopfront of a wool and textile shop: windows showing knitted jumpers and blankets, a glazed door, a fascia with dark green letters 'YLLE'."],
  portal_stone: [PORTAL, "3:4", "A baroque grey sandstone doorway portal: pilasters, a broken scrolled pediment with a carved coat of arms, a round fanlight, a heavy double door of dark oak with raised panels, iron studs and strap hinges."],
  portal_limestone: [PORTAL, "3:4", "A simple 17th-century Öland limestone door surround with a plain moulded frame and a straight lintel with a carved date '1647', a green-painted double door with diamond panels."],
  portal_arch: [PORTAL, "3:4", "A round-arched carriage gateway in rusticated grey granite blocks with a keystone, a pair of tall weathered oak gates with a small wicket door, iron studs."],
  portal_door_red: [PORTAL, "3:4", "A narrow townhouse doorway: a sandstone frame with ears at the top corners and a small cornice, a single oxblood-red panelled door with a brass knocker, a rectangular transom window above."],
  portal_door_blue: [PORTAL, "3:4", "A townhouse doorway: a plain painted stone frame with a small triangular pediment, a grey-blue painted double door with carved panels and a brass handle, a fanlight above."],

  // Stortorget
  hero_borshuset: [HERO_STYLE, "21:9", hero(50, 22, "The south front of Börshuset, the old Stock Exchange on Stortorget (Erik Palmstedt, 1773–78), home of the Swedish Academy and the Nobel Prize Museum: a Gustavian classical façade in pale cream-white lime render with light grey stone details. A rusticated ground floor with a row of tall round-arched openings (glazed arched doors and windows), two upper storeys of tall rectangular sash windows with small panes and plain moulded surrounds, the upper row smaller. At the centre a slightly projecting three-bay frontispiece with four giant Ionic pilasters over the arcaded ground floor and a clock set in the frieze; a strong continuous cornice at the top. About fifteen window axes, strictly symmetrical.")],
  hero_schantzska: [HERO_STYLE, "9:16", heroTall(7.4, 17.5, "The narrow front of Schantzska huset, Stortorget 20 (1650s): the famous deep oxblood-red house on Stortorget. Five storeys, three window axes, small-paned white-painted windows with white stone surrounds, and at the centre of the ground floor its richly carved grey sandstone baroque portal with pilasters and a scrolled top around a dark wooden double door. Smooth red lime render, a white cornice at the top.")],
  hero_seyfridtzska: [HERO_STYLE, "9:16", heroTall(6.7, 14.3, "The narrow front of Seyfridtzska huset, Stortorget 18: a 17th-century merchant's house in warm orange-ochre render. Four storeys, two to three window axes, small-paned white-painted windows with plain light surrounds, a modest sandstone door surround with a dark green panelled door at street level. A thin light cornice at the top.")],
  hero_grillska: [HERO_STYLE, "2:3", hero(12, 17.5, "The front of Grillska huset on Stortorget (Stortorget 3, Stadsmissionen): an old burgher house in pale yellow-ochre render with white-grey stone trims. Five storeys, four window axes of small-paned white windows, the ground floor with a café's tall windows and an arched sandstone doorway with a dark wooden door. A light cornice at the top.")],
  // Riddarholmen and Riddarhustorget
  hero_riddarhuset: [HERO_STYLE, "21:9", hero(58, 25, "The long front of Riddarhuset, the House of Nobility (Simon and Jean de la Vallée, Justus Vingboons, 1641–74), Dutch baroque: walls of deep red-brown with pale grey sandstone. A low basement, then two main storeys framed by a giant order of sandstone Corinthian pilasters between all eleven window axes, tall windows with sandstone frames and carved garlands, a central sandstone portal, a rich entablature. The top third of the frame is the lower steep tier of its famous curved säteri roof in dark weathered copper-black sheet with small dormers, running the full width to the top edge.")],
  hero_bondeska: [HERO_STYLE, "16:9", hero(33, 18, "The front of Bondeska palatset (Nicodemus Tessin the Elder, 1662–73), today the Supreme Court: a restrained Swedish baroque palace in pale yellow render with white-grey stone details. A rusticated ground floor with a central arched stone portal, two main storeys of tall windows with stone surrounds and small pediments over the principal floor, eleven window axes, strictly symmetrical, a heavy cornice at the top.")],
  hero_wrangelska: [HERO_STYLE, "16:9", hero(41, 21, "The front of Wrangelska palatset on Riddarholmen (Nicodemus Tessin the Elder, 1650s–60s), the Svea Court of Appeal: a long baroque palace in pale ochre-yellow render with white stone window surrounds. Four storeys of regular tall windows, thirteen window axes, a rusticated ground floor with a central stone portal, a plain cornice at the top.")],
  hero_stenbockska: [HERO_STYLE, "21:9", hero(39, 16, "The front of Stenbockska palatset on Birger Jarls torg, Riddarholmen (1640s, rebuilt later): a baroque palace in light yellow-beige render with white stone details. Three storeys, eleven window axes of tall small-paned windows with stone surrounds, a central stone portal with a coat of arms above around a dark wooden double door, a cornice at the top. Every opening is glazed or has its door: no blank or white panels.")],
  hero_gamla_riksdagshuset: [HERO_STYLE, "16:9", hero(49, 27, "The north front of Gamla riksdagshuset, the old parliament house on Birger Jarls torg, Riddarholmen: a large 19th-century neoclassical façade in warm orange-ochre render with white stone details. A rusticated ground floor with arched openings, four upper storeys of regular tall windows with white surrounds, the principal floor with pediments, a central projecting frontispiece with pilasters and a portal, a strong cornice at the top; about sixteen window axes, symmetrical.")],
  hero_riddarholmskyrkan: [HERO_STYLE, "16:9", hero(30, 17, "The north side of Riddarholmskyrkan, the medieval royal burial church: a nave wall of dark red monastic brick, stepped brick buttresses between tall pointed gothic windows with light stone tracery and leaded glass, a moulded brick cornice at the top, a small pointed-arch door with a stone frame at ground level.")],
  hero_norstedtshuset: [HERO_STYLE, "3:2", hero(32, 21.5, "The waterfront front of Norstedtshuset on Riddarholmen (Magnus Isæus, 1882–91), the Norstedts publishing house: a Dutch-renaissance revival façade in rich red brick with bands and trims of light sandstone. Four storeys of paired arched and rectangular windows with stone mullions, stone string courses, a rusticated stone ground floor, a decorated cornice at the top.")],
  // the lanes and Munkbron
  hero_petersenska: [HERO_STYLE, "16:9", hero(23.5, 13, "The front of Petersenska huset on Munkbron (1640s, for the merchant Herman Petersen): one of the richest baroque burgher houses in Stockholm, in deep plum-red render with grey sandstone. Four storeys of windows with carved sandstone frames and small pediments, and at the centre of the ground floor a lavish carved sandstone portal with columns, scrollwork and a coat of arms around a heavy dark wooden door. A cornice at the top.")],
  hero_oxenstierna: [HERO_STYLE, "3:2", hero(16.5, 11, "The front of Axel Oxenstiernas palats on Storkyrkobrinken (1650s), an Italian Renaissance palazzo in Stockholm: deep terracotta-red render with pale sandstone. A rusticated ground floor with an arched sandstone portal, two main storeys of tall windows with sandstone frames and alternating triangular and segmental pediments, sandstone pilaster strips at the corners, a cornice at the top.")],
  // the churches' fronts
  hero_storkyrkan_tower: [HERO_STYLE, "9:16", heroTall(16.6, 44, "The west tower front of Storkyrkan, Stockholm Cathedral (Johan Eberhard Carlberg, 1740s): a tall square baroque tower in warm ochre-yellow render with white-grey stone details. At the foot the church's great round-arched west portal with a stone frame and dark doors, above it tall round-arched windows, shallow pilasters at the corners, string courses marking the stages, a clock face high up, round-arched belfry openings with louvres near the top, and a cornice with a small balustrade at the very top edge.")],
  hero_storkyrkan_n: [HERO_STYLE, "16:9", heroBays(33, 20.5, "A stretch of the long north side of Storkyrkan, Stockholm Cathedral: the medieval brick nave re-clad in baroque warm ochre-yellow render. Shallow buttress pilasters in lighter render divide it into bays, each with one very tall pointed gothic window with stone tracery and leaded glass, a plinth at the foot, a plain cornice along the top.")],
  hero_tyska_tower: [HERO_STYLE, "9:16", heroTall(11.3, 41.5, "The front of the tower of Tyska kyrkan, the German Church (tower 1878–86): a slender square neo-gothic tower in dusty pinkish-beige render with sandstone details. A pointed-arch door with a stone frame at its foot, tall narrow lancet windows above, sandstone string courses marking each stage, a round clock face, paired tall pointed louvred belfry openings near the top, and a stone gallery at the very top edge.")],
  // Slottsbacken and the palace
  hero_tessinska: [HERO_STYLE, "5:4", hero(19.6, 17, "The front of Tessinska palatset on Slottsbacken (Nicodemus Tessin the Younger, 1690s), a Roman baroque palazzo: pale ochre-yellow render with white-grey stone details. A rusticated grey ground floor with a grand central stone portal flanked by columns, the principal floor of tall windows with pediments, a smaller upper storey, five window axes, a strong cornice at the top.")],
  hero_slott_n: [HERO_STYLE, "16:9", hero(55, 31, "The central part of the north front of Stockholms slott, the Royal Palace (Nicodemus Tessin the Younger), facing Lejonbacken: Roman baroque, rendered in warm sandstone-beige with grey stone details. A heavily rusticated ground floor with a central round-arched gateway, a mezzanine, two main storeys of tall windows with alternating pediments framed by giant Corinthian pilasters on the slightly projecting centre section, an attic storey of small square windows, a deep cornice and a stone balustrade along the top edge. Strictly symmetrical, about thirteen window axes.")],
  hero_slott_s: [HERO_STYLE, "16:9", hero(55, 31, "The central part of the south front of Stockholms slott, the Royal Palace, facing Slottsbacken: Roman baroque in warm sandstone-beige render with grey stone. At its centre the projecting frontispiece shaped like a Roman triumphal arch: four giant columns, statues in niches between them, a great round-arched central entrance; either side a rusticated ground floor, a mezzanine, two main storeys of tall windows with alternating pediments, an attic storey of small square windows, a deep cornice and a stone balustrade along the top edge. Strictly symmetrical.")],
  hero_slott_bays: [HERO_STYLE, "9:16", heroBays(17.5, 31, "A stretch of the long plain front of Stockholms slott, the Royal Palace: Roman baroque in warm sandstone-beige render with grey stone details. Four identical window axes: a rusticated ground floor with small windows, a mezzanine row, two main storeys of tall windows with alternating triangular and segmental pediments, an attic storey of small square windows, a deep cornice and a stone balustrade at the top edge.")],
  // Skeppsbron, the merchants' palaces on the quay
  hero_reisen: [HERO_STYLE, "1:1", hero(22, 20.7, "The quay front of Hotel Reisen at Skeppsbron 12, an 18th-century merchant's house: six storeys in warm brownish-pink render with white window surrounds, seven window axes of small-paned windows, the ground floor with tall arched windows and a hotel entrance under a small canopy, a light cornice at the top.")],
  hero_sjofartshuset: [HERO_STYLE, "16:9", hero(24, 14.3, "The quay front of Sjöfartshuset at Skeppsbron 10, an 18th-century merchant's palace: off-white lime render with pale grey stone trims, four storeys, nine window axes of small-paned windows with plain surrounds, a rusticated ground floor with a central arched stone portal, a cornice at the top.")],
  hero_sutthoffska: [HERO_STYLE, "9:16", heroTall(8.1, 22.5, "The narrow quay front of Sutthoffska palatset on Skeppsbron (18th century): a tall slim merchant's palace in dusty rose-red render with white stone window surrounds, six storeys, three window axes, a stone portal at the centre of the ground floor, a cornice at the top.")],
};

// names to draw: exact, or a prefix ending in * ("hero_*"); none — every piece not yet drawn
const only = process.argv.slice(2);
const wanted = (name) => only.some((o) => (o.endsWith("*") ? name.startsWith(o.slice(0, -1)) : o === name));
const todo = Object.entries(PIECES).filter(([name]) => (only.length ? wanted(name) : !existsSync(resolve(out, `${name}.png`))));
if (!todo.length) console.log("[texgen] nothing to draw");

for (const [name, [frame, aspectRatio, prompt]] of todo) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      // a hero carries its own framing: it is one real building, not a piece for any wall
      contents: [{ parts: [{ text: name.startsWith("hero_") ? `${prompt}\n\n${frame}` : `${prompt}\n\n${frame}\n\n${STYLE}` }] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio, imageSize: "2K" } },
    }),
  });
  const body = await res.json();
  const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!res.ok || !part) {
    console.error(`[texgen] ${name}: ${body.error?.message ?? body.candidates?.[0]?.finishReason ?? res.status}`);
    continue;
  }
  const file = resolve(out, `${name}.png`);
  writeFileSync(file, Buffer.from(part.inlineData.data, "base64"));
  console.log(`[texgen] ${name} → ${file.replace(web + "/", "")}`);
}
