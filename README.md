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
- **P** or **Esc** hands the camera to the map, over the roofs; **P** again
  takes you back down to where you stood. Over the map, drag to orbit, wheel
  to zoom, and click the minimap to fly somewhere.
- `?walk=0` opens on the map; `?t=0.85` sets the time of day (0..1);
  `?speed=600` runs the clock faster; `?crowd=0` empties the streets;
  `?q=low|medium|high` picks a quality preset.

## Layout

```
apps/web            the game: Next.js + three.js
  engine/           the renderer — plain three, one loop, no React
    city/           Gamla Stan from the OSM data: walls, roofs, façades, ground, lanterns, trees
    actors/         the walker, the street crowd, the car (no model shipped)
    render/         sky, sun, water, clouds, weather, shadows, post chain
    physics/        Rapier colliders for the city, shared by walker and car
  world/            gamla-stan.json, the city as the engine reads it
  src/              the React shell: one canvas, a minimap, a tiny store
  scripts/city/     the pipeline that builds world/gamla-stan.json
apps/server         the presence server (rooms, positions, chat)
packages/protocol   the messages the two speak
```

## The city pipeline

`world/gamla-stan.json` is committed; these only matter when rebuilding it.

- `pnpm --filter web city:fetch` asks Overpass for the buildings, streets,
  islands and trees of Gamla Stan (`scripts/city/osm-fetch.mjs`,
  `osm-islands.mjs`, `osm-trees.mjs`) into `assets-src/osm/`.
- `pnpm --filter web city:build` turns that into `world/gamla-stan.json`:
  footprints, heights, roof skeletons, street widths, planted trees and the
  terrain grid (`scripts/city/osm-build.ts`).
- `city:textures`, `city:texgen`, `city:facades`, `city:heroes`,
  `city:ground` and `city:trees` make the KTX2 texture sets under
  `public/engine/tex/`; `city:walk` probes the physics ground.
- `pnpm --filter web perf` measures the frame against `apps/web/perf-log.json`
  (needs the dev server and a GPU).
