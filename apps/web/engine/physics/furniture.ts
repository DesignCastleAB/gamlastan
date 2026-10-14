import type RAPIER_NS from "@dimforge/rapier3d-compat";

/**
 * The street furniture as solids: every tree's trunk and every lantern post,
 * LED mast and wire pole, so the walker walks round them and the car knocks
 * into them (actors/walker.ts, actors/car.ts).
 *
 * Their places are the renderers' own (city/grove.ts `trunks`, city/lanterns.ts
 * `posts`, gathered by city/osm-city.ts `furniture()`), so a trunk is solid
 * exactly where it is drawn. Each is an upright cylinder in one fixed body,
 * from a metre under its foot (wherever the ground is shaped to, it reaches
 * it) to its height: a trunk to where it forks, a post to its lantern.
 *
 * They sit in their own collision group, `FURNITURE`: bodies meet them, but
 * the cameras' casts leave them out (`CAMERA_CAST`), so a chase or follow
 * camera sweeping past a lamp post does not jump in to its near side and out
 * again.
 */
export interface Post {
  x: number;
  z: number;
  /** the ground's height at its foot */
  y: number;
  r: number;
  /** its height above the ground */
  h: number;
}

/** membership in the high 16 bits, the groups it meets in the low 16 (Rapier's `InteractionGroups`) */
const groups = (member: number, filter: number) => ((member << 16) | filter) >>> 0;
const FURNITURE_BIT = 0x0002;
/** a piece of furniture: its own group, meeting everything */
export const FURNITURE = groups(FURNITURE_BIT, 0xffff);
/** a camera's shape cast: meets everything but the furniture */
export const CAMERA_CAST = groups(0x0001, 0xffff & ~FURNITURE_BIT);

export function addFurnitureColliders(R: typeof RAPIER_NS, world: RAPIER_NS.World, posts: Post[]): number {
  const body = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const p of posts) {
    const y0 = p.y - 1;
    const y1 = p.y + p.h;
    world.createCollider(
      R.ColliderDesc.cylinder((y1 - y0) / 2, p.r)
        .setTranslation(p.x, (y0 + y1) / 2, p.z)
        .setCollisionGroups(FURNITURE)
        // iron and bark: a car glances off with a knock rather than sticking
        .setFriction(0.3)
        .setRestitution(0.2),
      body,
    );
  }
  return posts.length;
}
