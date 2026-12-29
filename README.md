# Gamla Stan

A multiplayer walk through Stockholm's old town, in the browser.

The city is the real Gamla Stan — Stadsholmen, Riddarholmen, Helgeandsholmen
and Strömsborg — built from OpenStreetMap data: every house with its real
footprint, height, roof and colour, every lane, square and flight of steps,
the quays and the water round them. The sun is where it really is over
Stockholm at this moment; the weather and the lamps follow it. You walk it as
one of a handful of figures, among a street crowd and, when the server is up,
among everyone else who is walking it too.

Map data © OpenStreetMap contributors, ODbL 1.0
(https://www.openstreetmap.org/copyright). The façade, ground and roof
textures were drawn with an image model from written descriptions of the
real buildings; the building kit was generated in Blender. Each shipped model
carries its author and licence in `apps/web/public/engine/manifest.json`.

## Running it

```
pnpm install
pnpm dev        # the web app, on http://localhost:3200
pnpm server     # the presence server (apps/server), for walking with others
```

`pnpm build` makes the production build; `pnpm typecheck` and `pnpm test`
run over every package.

## Controls

- **WASD** or the arrows walk, relative to the camera; **Shift** runs;
  **Space** jumps.
- The mouse turns the camera round you (click the canvas to lock the pointer,
  or drag); the wheel brings it in or out.
- The minimap follows you and names the street or square. North is up.
  **P** or a click on the minimap on foot opens the view over the roofs.
  Click the island map to fly somewhere, drag to pan, right-drag to orbit
  and scroll to zoom. **P** takes you back to where you stood.
- **1** waves, **2** sits down or stands up, and **G** dances on foot.
  Stand still near a bench or the edge of Skeppsbron to sit there. Elsewhere
  you sit on the ground. **Enter** opens chat.
- **H** toggles photo mode on foot. Right-drag to orbit and scroll for a
  close-up. The controls, minimap and names disappear. Model credits stay visible.
- **E** calls the car or gets you in or out. At the wheel **W/S** drive and
  brake (**S** again reverses), **A/D** steer, **Space** is the handbrake and
  **G** changes to the next car in the garage. **R** resets the car and **M**
  toggles engine sound. **Esc** parks and opens the map.
  `?drive=1` starts at the wheel and
  `?car=<id>` picks the car.
- `?weather=clear|overcast|rain|snow` sets the weather;
  `?walk=0` opens on the map; `?t=0.85` sets the time of day (0..1);
  `?speed=600` runs the clock faster; `?crowd=0` empties the streets;
  `?q=low|medium|high` picks a quality preset.

## Layout

```
apps/web            the game: Next.js + three.js
  engine/           the renderer — plain three, one loop, no React
    city/           Gamla Stan from the OSM data: walls, roofs, façades, ground, lanterns, trees
    actors/         the walker, the street crowd, the car, its engine and gearbox, the garage
    render/         sky, sun, water, clouds, weather, shadows, mirrors, light in the air, bloom, grade
    physics/        Rapier colliders for the city, shared by walker and car
  world/            gamla-stan.json, the city as the engine reads it; roads.json, its roads as planned; cars.json, the garage
  src/              the React shell: one canvas, a minimap, a tiny store
  scripts/city/     the pipeline that builds world/gamla-stan.json
apps/server         the presence server (rooms, positions, chat)
packages/protocol   the messages the two speak
```

## The garage

The cars are data: `world/cars.json` lists each with its data sheet (mass,
torque, gears, driven wheels, grip), and the same physics drives them all. The
Porsche 911 (by Karol Miklas, CC BY-SA 4.0, credited on screen while driven)
is the first; the others are built in code. To add one:

```
pnpm --filter web car:add -- --file volvo.glb --inspect
pnpm --filter web car:add -- --file volvo.glb --name "Volvo 240" --credit "Volvo 240 by …" --licence "CC BY 4.0" \
    --mass 1300 --torque 190 --drive rwd --front wheel_fl,wheel_fr --rear wheel_rl,wheel_rr
pnpm --filter web car:add -- --remove volvo-240
```

It refuses a model without wheels to turn, of the wrong size, too heavy to
download, or without a licence, and says what to give (`scripts/car-add.ts`
lists every option).

## The city pipeline

`world/gamla-stan.json` is committed; these only matter when rebuilding or
extending it. The world is made of **areas**, listed in `world/areas.json`:
each a box of the real map, how its land is found (OpenStreetMap islands by
name, or a box of the mainland less its water), where its ground heights come
from, and how its car roads are told from its lanes
(`scripts/city/areas.mjs` says what each field means). Gamla Stan is the first.

- `pnpm --filter web city:fetch [id …]` asks Overpass for each area's
  buildings, streets, water, islands and trees (`scripts/city/osm-fetch.mjs`)
  into `assets-src/osm/<id>.json`.
- `pnpm --filter web city:heights [id …]` samples Google's Elevation API over
  the areas whose `ground.source` is `google`
  (`GOOGLE_MAPS_API_KEY` in `apps/web/.env`).
- `pnpm --filter web city:build` turns that into `world/gamla-stan.json`:
  land outlines, footprints, heights, roof skeletons, street widths and which
  streets are car roads, planted trees and the terrain grid
  (`scripts/city/osm-build.ts`). An area with no raw data here is kept exactly
  as the world file has it; `--keep id,id` or `--keep-built` keeps others too.
- `pnpm --filter web city:fetch [id …] --roads` asks for the roads' own detail
  (lanes, turn arrows, crossings, signals, kerbs, sidewalks, parking) and
  `pnpm --filter web city:roads` lays it out as `world/roads.json`:
  carriageways, pavements and markings (`scripts/city/roads.ts`).
  `city:drive` drives every road end to end without a browser (`PART=1/4` for
  a quarter of them, `CAR=<id>` for another car).
- `pnpm --filter web city:check` says what each area has and what it lacks.
- `city:textures`, `city:texgen`, `city:facades`, `city:heroes`,
  `city:ground` and `city:trees` make the KTX2 texture sets under
  `public/engine/tex/`; `city:walk` probes the physics ground.
- `pnpm --filter web perf` measures the frame against `apps/web/perf-log.json`
  (needs the dev server and a GPU).

### Extending the map

```
pnpm --filter web city:extend -- --place "Skeppsholmen"
pnpm --filter web city:extend -- --name "Södra Norrmalm" --bbox 59.3285,18.058,59.3345,18.076
pnpm --filter web city:extend -- --remove norrmalm
```

`city:extend` adds an area to `world/areas.json`, fetches it, builds it beside
the areas already there (which are kept untouched) and prints the check: what
is **needed** before the area can be played, and what is missing **for Gamla
Stan's quality** — each with what to give or run to close it. It builds what it
can and asks for the rest; it does not guess. Typically it asks for:

- **a box**, when the place is only a point in OpenStreetMap;
- **the road in**, when no street or bridge joins the new area to the old
  (Skeppsholmen's bridge lands on Blasieholmen, not on Gamla Stan);
- **ground heights**: a Google Maps Platform key for the Elevation API, or
  heights pinned by hand (`scripts/city/ground/gamla-stan.json` is the model) —
  without them the land is level;
- **the landmarks' own façades** and **what the district is built of**: new
  houses wear Gamla Stan's old-town kit until told otherwise.

The roads are OpenStreetMap's: every street, bridge and flight of steps where
it runs and as wide as it is mapped. Car roads — asphalt, painted lines, road
lights — are the classified roads plus the unclassified and residential
streets open to motor traffic and not mapped as setts or paving; Gamla Stan
keeps its own rule (its lanes stay cobbled). The world is still one file loaded
in one piece, and the engine's water and view reach about 1.25 km from
Stortorget: the check says when an extension outgrows either.
