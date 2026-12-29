# Gamla Stan

A multiplayer walk through Stockholm's old town. `README.md` says what is
where and how to run it.

## Ports

The dev server is on :3200 and the presence server on :4100. Ports 3100 and
4000 belong to another project on this machine: never use them.

## Extending the map

When someone asks for the map to reach a new place, do not edit
`apps/web/world/gamla-stan.json` or the build by hand: run

    pnpm --filter web city:extend -- --place "<name>"
    pnpm --filter web city:extend -- --name "<name>" --bbox <south,west,north,east>

and read its output (`README.md`, "Extending the map"). It adds the area to
`apps/web/world/areas.json`, builds it beside the areas already built — which it
never changes — and lists what is MISSING: needed before the area can be played,
and for Gamla Stan's quality. **Put that list to whoever asked, as questions, and
wait for the answers** (a box, the road in, a key for the heights, the
landmarks, what the district is built of). Do not invent heights, façades or a
road that OpenStreetMap does not have. An area whose check still says NEEDED is
not finished: say so rather than commit it as done. `city:extend -- --remove
<id>` takes an area out again.

The roads must stay the real ones: a street is drivable because OpenStreetMap
maps it as one (`carRoad` in `apps/web/scripts/city/osm-build.ts`), never
because it was drawn in.

The raw map data (`apps/web/assets-src/`) is not in git and OpenStreetMap
changes daily: an area fetched again is not the area that was built. Rebuild an
existing area only when asked to.

The roads' layout (`apps/web/world/roads.json`: lanes, kerbs, crossings) is made
by `city:roads` from OpenStreetMap too; do not edit it by hand.

## Adding a car

Run `pnpm --filter web car:add -- --file <x.glb> …` (`README.md`, "The garage")
rather than editing `apps/web/world/cars.json`. If it refuses, put what it asks
for to whoever asked; never make up a model's author or licence.

## Git safety

**Never run any of these without first satisfying (a) or (b):**

- `git reset --hard`
- `git checkout -- .`
- `git clean` (any flags)
- `git stash drop`
- `git filter-repo`

  (a) `git status` is clean — confirm it, do not assume it; or
  (b) ask the owner explicitly, **showing the list of files that would change**,
      and wait for an answer.

**Never with a dev server running.** Stop it first. A running `next dev` writes
into `.next` while the tree moves under it, and its recompiles overwrite the
webpack cache that would otherwise be the last copy of a lost file.

**`git filter-repo` and any history rewrite require a clean tree — commit or
stash first — and never run `gc --prune` after one on the same day.** The
rewrite discards uncommitted changes to tracked files; the `gc` is what makes
that irreversible.

**Commit at the end of every green step.** A tree that typechecks and passes its
tests is worth more in git than in a working directory. Uncommitted work is the
only kind that can be lost.

### Tools

`.githooks/pre-commit` rejects any staged file over 50 MB. It runs because
`core.hooksPath` points at `.githooks`, which is local config, so a fresh clone
must set it once: `git config core.hooksPath .githooks`.
