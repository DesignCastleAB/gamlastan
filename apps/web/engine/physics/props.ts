import type RAPIER_NS from "@dimforge/rapier3d-compat";
import type { Movable } from "../city/street-furniture";
import { FURNITURE } from "./furniture";

/**
 * What a car can send flying: litter bins, and the cars parked along the kerb.
 *
 * Each is a dynamic body asleep where it stands, so a street full of them
 * costs nothing until one is hit. A parked car is a tonne and a half on locked
 * tyres: it shunts a metre, turns, and stops. A bin goes over. Only what is
 * awake has its instance moved (city/street-furniture.ts `Movable.place`).
 *
 * Every player's town has its own: a knocked bin is not sent to the room.
 */
export class Props {
  private readonly bodies: { body: RAPIER_NS.RigidBody; it: Movable }[] = [];

  constructor(R: typeof RAPIER_NS, world: RAPIER_NS.World, items: Movable[]) {
    for (const it of items) {
      const car = it.kind === "car";
      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(it.x, it.y, it.z)
          .setRotation({ x: 0, y: Math.sin(it.heading / 2), z: 0, w: Math.cos(it.heading / 2) })
          .setLinearDamping(car ? 0.6 : 0.2)
          .setAngularDamping(car ? 1.2 : 0.4)
          .setCcdEnabled(!car)
          .setSleeping(true),
      );
      const [hx, hy, hz] = it.half;
      const shape = car ? R.ColliderDesc.roundCuboid(hx - 0.1, hy - 0.1, hz - 0.1, 0.1) : R.ColliderDesc.cylinder(hy, hx);
      world.createCollider(shape.setMass(it.mass).setFriction(car ? 0.75 : 0.5).setRestitution(car ? 0.12 : 0.3).setCollisionGroups(FURNITURE), body);
      this.bodies.push({ body, it });
    }
  }

  /** after the world has stepped: what is moving takes its picture with it */
  update() {
    for (const { body, it } of this.bodies) {
      if (body.isSleeping()) continue;
      const p = body.translation();
      // off the quay: it sinks, and stays there
      if (p.y < -12) {
        body.setEnabled(false);
        continue;
      }
      it.place(p, body.rotation());
    }
  }
}
