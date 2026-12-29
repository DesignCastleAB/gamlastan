<div align="center">

# Gamla Stan

**Walk, and drive, through Stockholm's real old town. In your browser.**

<img src="docs/screenshots/rooftops.jpg" alt="The rooftops of Gamla Stan on a summer evening, with the German Church and the Royal Palace" width="100%">

[Run it](#run-it-in-two-minutes) · [Add a neighbourhood](#add-the-next-neighbourhood) · [Add a car](#the-garage) · [Help it grow](#help-it-grow)

</div>

This is not a made-up city. Its 586 buildings stand on their real footprints,
its streets and lanes run where they really run, and the sun is where it is
over Stockholm right now. Cross Stortorget with friends, get into a Porsche 911
on Skeppsbron, wait at the red light, and watch the palace reflected in the
water.

It is all plain three.js and TypeScript, built from open map data by scripts in
this repo. **One command starts the next neighbourhood.** Yours, maybe.

<table>
<tr>
<td width="50%"><img width="100%" src="docs/screenshots/night-drive.jpg" alt="Driving on a rainy night, lamps reflected in the wet asphalt"><br><b>Night rain.</b> Lamps glow, headlights cut the dark, wet streets mirror both.</td>
<td width="50%"><img width="100%" src="docs/screenshots/water.jpg" alt="The Royal Palace reflected in the water at evening"><br><b>Evening light.</b> The Royal Palace, mirrored in the water.</td>
</tr>
<tr>
<td><img width="100%" src="docs/screenshots/snow-drive.jpg" alt="The same street under snow"><br><b>Snow.</b> It settles on pavements and roofs, and your tyres feel it.</td>
<td><img width="100%" src="docs/screenshots/canal.jpg" alt="Painted houses and roads by the water, seen from Riddarholmen"><br><b>From Riddarholmen.</b> Real streets and real footprints, all the way to the cathedral.</td>
</tr>
</table>

## What is inside

- **A real place.** Footprints, heights, roofs, squares, stairs and quays from
  OpenStreetMap.
- **Streets planned as streets.** Lanes, kerbs, crossings, turn arrows, signals
  and signs where the map has them. A test car drives every road, end to end.
- **Cars that behave.** Torque curve, automatic gearbox, and grip that changes
  with asphalt, setts, rain and snow. Bins and parked cars can be knocked about.
- **Light worth stopping for.** Planar reflections, sun shafts, glowing lamps,
  puddles, snow, and a colour grade that follows the hour and the weather.
- **Other people.** Run the presence server to walk and chat together.
- **Small enough to read.** No game engine: three.js, Rapier and Next.js.

## Run it in two minutes

You need [Node.js](https://nodejs.org) 22.5 or newer and [pnpm](https://pnpm.io) 9.

```
git clone https://github.com/DesignCastleAB/gamlastan.git
cd gamlastan
pnpm install
pnpm dev               # then open http://localhost:3200
```

To walk with others, start the presence server in a second terminal:

```
pnpm run server
```

No keys or accounts are needed. If it runs slowly, open
`http://localhost:3200/?q=low`.

Then try these:

| Open | To see |
| --- | --- |
| `/?drive=1` | the wheel of the Porsche |
| `/?drive=1&t=0.93&weather=rain` | a rainy night drive |
| `/?t=0.8&date=2026-06-15&weather=clear` | a midsummer evening |
| `/?weather=snow` | the town under snow |
| `/?walk=0` | the whole island from above |

`pnpm build` makes the production build; `pnpm typecheck` and `pnpm test`
run over every package.

## Add the next neighbourhood

Gamla Stan is the first area, not the last. Name a place, and the pipeline
fetches its map, builds its houses and roads, and lists what is still missing:

```
pnpm --filter web city:extend -- --place "Skeppsholmen"
```

It never invents a road or a height. What the map does not know, it asks you
for. [How extending works](#extending-the-map) has the details. New areas join
on to Gamla Stan today, so its neighbours are the natural next step:
Skeppsholmen, Norrmalm, Slussen, Södermalm.

## Help it grow

Fork it, build something, and open a pull request. Good places to start:

- **Render a new place.** Add a neighbouring district, with the bridge that
  leads there.
- **Give a landmark its face.** Many known buildings still wear the common
  façade.
- **Put a car in the garage.** One command checks a model and adds it.
- **Go beyond the island.** Loading the world in pieces would let it grow to a
  whole city.
- **Fix the map itself.** Better heights and lanes in
  [OpenStreetMap](https://www.openstreetmap.org) make this town better too.

Not a programmer? Open an issue with the place you would like to walk through,
or a screenshot of something that looks wrong. If you like where this is going,
a star helps others find it.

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
  close-up. The controls, minimap, names and credits disappear until you leave.
- **E** calls the car to the nearest street, gets in when you stand by it, and
  gets out again. At the wheel **W/S** drive and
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

## Credits and licences

- Map data © OpenStreetMap contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright).
- Porsche 911 Carrera 4S by Karol Miklas, CC BY-SA 4.0 (optimised copy, same
  licence). Porsche is a trademark of its owner; this project is not connected
  to it.
- The people are Mixamo characters (Adobe), under Mixamo's own terms.
- The façade, ground and roof textures were drawn with an image model from
  written descriptions of the real buildings; the building kit was generated in
  Blender.
- Each model's author and licence, and what is still unconfirmed, is in
  `apps/web/public/engine/manifest.json` and `apps/web/world/cars.json`.

The code has no licence file yet.
