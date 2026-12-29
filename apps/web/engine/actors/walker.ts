import type RAPIER_NS from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { loadersFor } from "../core/loaders";
import type { CityData } from "../city/osm-city";
import { groundAt, setTerrain } from "../city/terrain";
import { CityPhysics, loadRapier, WATER_Y, type CityPhysicsStats } from "../physics/city-physics";
import { CAMERA_CAST } from "../physics/furniture";
import { Emotes } from "./emotes";
import type { SitSpot } from "./sit-spots";

/**
 * The player, walking the real Gamla Stan.
 *
 * A third-person walker: WASD / arrows move relative to the camera, Shift
 * runs, Space jumps, G (standing still) dances until they move, 1 waves, and 2
 * sits — on the nearest bench or quay kerb within reach (actors/sit-spots.ts,
 * set down on it and turned its way), else on the ground — until a step
 * stands them up; the mouse (pointer-locked on click, or dragged) turns the
 * camera round them and the wheel brings it in or out. Esc lets go of the
 * mouse, and a second Esc (or P) hands the camera back to the map controls.
 * H is photo mode: the HUD goes (`gamlastan:photo` on the window, `{ on }`),
 * the right button orbits too, and the wheel comes in to a metre.
 *
 * The wave, the sit and the dance are posed on the rig by hand over the clips
 * (actors/emotes.ts): the figures carry no clips for them. The room hears
 * them as the walker's `anim` (`Pose`), and draws them the same way.
 *
 * Nothing here is loaded until the first walk: Rapier's wasm, the city's
 * colliders (physics/city-physics.ts) and the character all arrive on the
 * first `enter()`.
 *
 * The character is one file, `WalkerOptions.model`: one of the looks in
 * actors/looks.ts (`walker.glb` by default). Any figure can be dropped in as
 * long as it keeps the contract:
 *
 * - a glTF in metres, Y up, standing on y = 0 and facing +z, about 1.7–1.8 m
 *   tall (the capsule is `HEIGHT`);
 * - a Mixamo-named skeleton skinning the meshes: `Hips`, `LeftFoot`,
 *   `RightToeBase` and so on, with or without Mixamo's `mixamorig…` prefix;
 * - clips named for what they are: `idle` and `run` at least; `walk`, `jump`
 *   and `dance` if it has them. Without a walk the run stands in, slowed to the
 *   walking pace; without a jump a stride of the run is held in the air; without
 *   a dance, G is a bob posed by hand. A new export with a `walk` or a `jump` is
 *   picked up as it loads, nothing to change here;
 * - the loops in place (root motion out of the ground plane), the jump a
 *   standing jump with its own rise. The hips' translation may be keyed in
 *   metres or as Mixamo's centimetre offsets from the rest pose: `fixHips`
 *   tells which from the clip and puts the latter right.
 *
 * The clips' ground speeds are measured from the figure's own feet as it
 * loads (`calibrate`), so a longer or shorter stride needs no retuning here;
 * the console says what it found.
 *
 * The body is Rapier's kinematic character controller on a capsule the
 * figure's height: it slides along walls, steps up kerbs and onto the bridges,
 * snaps down onto the cobbles, and falls when there is nothing under it. Off a
 * quay there is nothing under it; the walker is fished out of the water back
 * onto the last stone they stood on.
 *
 * The legs are phase-locked: walk and run are both sampled at one shared phase
 * that advances with the ground speed over the blended stride, so the feet
 * keep to the cobbles at every speed between a stroll and a sprint instead of
 * skating while one clip fades into the other.
 *
 * `update` runs only while walking and allocates nothing but what Rapier's
 * shape cast hands back (rule 2).
 */

/** the player's figure when none is asked for (see above; actors/looks.ts) */
export const DEFAULT_MODEL = "/engine/walker.glb";
/** the name over the player's head when none is given */
export const DEFAULT_NAME = "walker";

/** capsule: 1.76 m tall overall, as the figure is */
const HEIGHT = 1.76;
const RADIUS = 0.28;
const HALF = HEIGHT / 2 - RADIUS;
/** the controller's skin: it keeps this far off every surface */
const SKIN = 0.02;
/**
 * The figure is drawn this much above the capsule's foot: the capsule stands
 * `SKIN` over the islands' collider, and the lanes and squares are drawn 4–8 cm
 * over it (city/osm-city.ts `ground`; the car's `VISUAL_LIFT` is the same
 * allowance), so drawn at the capsule's foot the soles were a few centimetres
 * into the setts.
 */
const FIGURE_LIFT = 0.04;

const WALK_SPEED = 1.7;
const RUN_SPEED = 4.8;
/** how quickly the ground speed reaches what the keys ask for (1/s): brisk on the ground, little in the air */
const ACCEL_GROUND = 10;
const ACCEL_AIR = 1.5;
const GRAVITY = 20;
const JUMP_SPEED = 6.8;
/** a jump pressed this soon before landing, or this soon after walking off an edge, still counts */
const JUMP_GRACE = 0.15;

/**
 * The clips' own ground speed, m/s — how fast a planted foot travels back
 * under the hips — and so each cycle's stride: what the phase advances
 * against. Too low and the feet skate backwards, too high and forwards. These
 * are the stock walker's; each figure's own are measured as it loads
 * (`calibrate`), and these stand only if that fails.
 */
const CLIP_WALK_SPEED = 1.55;
const CLIP_RUN_SPEED = 3.8;
/**
 * The jump clip is a standing jump: a crouch, the flight, a landing. In the air
 * we play only its flight, from `JUMP_FROM` to `JUMP_TO` of the way through it
 * (Mixamo's: 0.52 s to 1.15 s of 1.93 s), stretched over the time the physics
 * keeps the body up.
 */
const JUMP_FROM = 0.27;
const JUMP_TO = 0.6;
/**
 * The landing: after a fall of more than `LAND_MIN` s, the jump clip's own
 * landing (from `JUMP_TO` to its end) plays over `LAND_TIME` s, blended in
 * over the legs as they walk on; harder the longer the fall, which also takes
 * a little of the speed and dips the camera.
 */
const LAND_MIN = 0.35;
const LAND_TIME = 0.42;
/** how much of the clip's landing (from JUMP_TO to its end) that time plays: its first part, the knees taking the weight */
const LAND_CLIP = 0.6;
/** with no jump clip, the moment of the run held in the air, as a fraction of its cycle */
const HELD_STRIDE = 0.3;
/** the most the walker turns, rad/s, and how quickly it gets to that rate (1/s): a turn winds up and settles, it never snaps */
const TURN_MAX = 9;
const TURN_ACCEL = 18;

/** the point the camera looks at, above the feet */
const EYE = 1.5;
const CAM_DIST = 4.2;
const CAM_PITCH = 0.07;
const CAM_MIN = 1.6;
/** in photo mode the wheel brings the camera in this close */
const CAM_MIN_PHOTO = 1;
const CAM_MAX = 12;
const PITCH_MIN = -0.35;
const PITCH_MAX = 1.25;
/** the camera sphere the shape cast pushes back from walls */
const CAM_RADIUS = 0.22;
const LOOK_SPEED = 0.0028;

/** Stortorget's middle, the city's origin (city/osm-city.ts); set down on its ground at the first stand */
const SPAWN = new THREE.Vector3(2, 0, 4);
/** Across the open square, towards the shops and the lane beyond. */
const SPAWN_FACING = Math.PI - 1.25;

export type Clip = "idle" | "walk" | "run" | "jump" | "dance";
/** what a figure is doing, as the room hears it: a clip, or an emote posed by hand over one (actors/emotes.ts) */
export type Pose = Clip | "wave" | "sit";
type State = "off" | "loading" | "on";

export interface WalkerInfo {
  /** who the player is: the name over their head */
  name: string;
  /** the figure's file, and its clips as measured on it (`calibrate`): walk and run speeds, m/s, and the feet's lowest point, m */
  model: string;
  clips: Partial<Record<Clip, { speed: number; feet: number; duration: number }>>;
  state: State;
  position: [number, number, number];
  velocity: [number, number, number];
  grounded: boolean;
  /** the clip with the most weight, or the emote posed over it (sitting, waving, dancing) */
  anim: Pose;
  weights: Record<Clip, number>;
  facing: number;
  cameraDistance: number;
  respawns: number;
  physics: CityPhysicsStats | null;
  /** what the figure measures, top to toe, once loaded */
  figureHeight: number;
}

export interface WalkerOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  data: CityData;
  /** set a material up for the shadow cascades (render/shadows.ts) */
  prepare: (m: THREE.Material) => void;
  /**
   * The city's physics, shared with the car (actors/car.ts) so the two bodies
   * meet in one world: the engine owns it and hands out the same instance. Without
   * one the walker builds (and disposes) its own.
   */
  physics?: () => Promise<CityPhysics>;
  /** cast these meshes' shadows only into the cascades near `at` (render/shadows.ts `limit`) */
  limitShadow?: (at: THREE.Object3D, reach: number, casters: THREE.Object3D[]) => () => void;
  /** the figure's file (actors/looks.ts); `DEFAULT_MODEL` without one */
  model?: string;
  /** the name over the player's head; `DEFAULT_NAME` without one */
  name?: string;
  /** the nearest place to sit within reach of (x, z) (actors/sit-spots.ts), or null: `2` then sits on the ground */
  sitSpot?: (x: number, z: number) => SitSpot | null;
  /** a click on the canvas at these normalised device coordinates: true when something under it (another's name tag) took the click */
  onStep?: (at: THREE.Vector3, speed: number, foot: number, landing: boolean) => void;
  onClick?: (ndcX: number, ndcY: number) => boolean;
}

export class Walker {
  state: State = "off";
  readonly root = new THREE.Group();

  private R: typeof RAPIER_NS | null = null;
  private physics: CityPhysics | null = null;
  private body: RAPIER_NS.RigidBody | null = null;
  private collider: RAPIER_NS.Collider | null = null;
  private controller: RAPIER_NS.KinematicCharacterController | null = null;
  private camBall: RAPIER_NS.Ball | null = null;
  /** filled by the controller for each contact, reused */
  private hit: RAPIER_NS.CharacterCollision | undefined;
  private loading: Promise<void> | null = null;
  private disposed = false;

  private mixer: THREE.AnimationMixer | null = null;
  private leftFoot?: THREE.Object3D;
  private rightFoot?: THREE.Object3D;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private readonly weights: Record<Clip, number> = { idle: 1, walk: 0, run: 0, jump: 0, dance: 0 };
  /** the figure has no jump of its own: in the air a stride of the run is held (`figure`) */
  private heldJump = false;
  /** dancing (G, standing still): until the player moves */
  private dancing = false;
  /** sitting (2, standing still): until the player moves */
  private sitting = false;
  /** the emotes posed on the rig over the clips (actors/emotes.ts), once the figure is in */
  private emotes: Emotes | null = null;
  /** photo mode (H): the HUD away, the right button orbiting, the camera in to a metre */
  private photo = false;
  private phase = 0;
  private figureHeight = 0;
  private readonly model: string;
  private readonly name: string;

  // body state: `pos` is the feet, the capsule's centre is HEIGHT/2 above
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly safe = new THREE.Vector3();
  private grounded = false;
  private sinceGround = 0;
  private sinceJumpPressed = Infinity;
  private airTime = 0;
  /** since the last landing, s, and how hard it was (0..1) */
  private landT = Infinity;
  private landHard = 0;
  /** how fast the walker really covers the ground, m/s: what the legs keep pace with */
  private groundSpeed = 0;
  /** rad/s */
  private turnRate = 0;
  private facing = Math.PI;
  private respawns = 0;

  // camera
  private yaw = 0;
  private pitch = CAM_PITCH;
  private dist = CAM_DIST;
  private camDist = CAM_DIST;
  private readonly eye = new THREE.Vector3();
  private readonly keys = new Set<string>();
  private dragging = false;

  // scratch
  private readonly wish = new THREE.Vector3();
  private readonly off = new THREE.Vector3();
  private readonly desired = { x: 0, y: 0, z: 0 };
  private readonly moved = { x: 0, y: 0, z: 0 };
  private readonly next = { x: 0, y: 0, z: 0 };
  private readonly castFrom = { x: 0, y: 0, z: 0 };
  private readonly castDir = { x: 0, y: 0, z: 0 };
  private static readonly NO_ROT = { x: 0, y: 0, z: 0, w: 1 };

  constructor(private readonly o: WalkerOptions) {
    this.model = o.model || DEFAULT_MODEL;
    this.name = o.name?.trim() || DEFAULT_NAME;
    this.root.name = "walker";
    this.root.visible = false;
    o.scene.add(this.root);
  }

  get active() {
    return this.state === "on";
  }

  /**
   * Load what walking needs (once) and take the camera: the first time on
   * Stortorget facing across the square, after that where he was left standing — or at
   * `at`, facing `facing` (radians, 0 along +z, as the car's heading: out of the
   * car he faces the way it does), with the camera behind him.
   */
  async enter(at?: THREE.Vector3, facing = SPAWN_FACING): Promise<void> {
    if (this.state === "on" || this.disposed) return;
    this.state = "loading";
    const first = !this.loading;
    this.loading ??= this.load();
    await this.loading;
    if (this.disposed) return;
    if (first || at) {
      this.spawn(at ?? SPAWN.clone().setY(groundAt(SPAWN.x, SPAWN.z) + 0.05));
      // the camera sits at +(sin yaw, cos yaw) from him, so behind a man facing `facing` it is at yaw = facing - π
      this.facing = facing;
      this.yaw = facing - Math.PI;
      this.root.rotation.y = facing;
      this.pitch = CAM_PITCH;
    }
    this.camDist = this.dist;
    this.collider?.setEnabled(true);
    this.standing = false;
    this.state = "on";
    this.listen(true);
  }

  /**
   * Give the camera back; returns where he stood, for the orbit camera to look at. `stay`: he stays
   * in the world where he stood — idling, visible from the map — rather than vanishing (into the car
   * he does vanish).
   */
  exit(stay = false): THREE.Vector3 {
    this.state = "off";
    this.setPhoto(false);
    this.dragging = false;
    this.sinceJumpPressed = Infinity;
    if (!stay) {
      this.sitting = false;
      this.dancing = false;
    }
    this.standing = stay && this.mixer !== null;
    this.root.visible = this.standing;
    if (this.standing) {
      this.vel.set(0, 0, 0);
      this.groundSpeed = 0;
      this.fade = 1;
      for (const m of this.mats) m.opacity = 1;
    }
    // gone, he is not in the world (the car must not hit where he last stood); left standing, he is
    this.collider?.setEnabled(this.standing);
    this.listen(false);
    this.keys.clear();
    if (document.pointerLockElement === this.o.canvas) document.exitPointerLock();
    return this.eye;
  }

  private async load() {
    const t0 = performance.now();
    const loader = loadersFor(this.o.renderer).models;
    const shared = this.o.physics;
    const [physics, gltf] = await Promise.all([shared ? shared() : loadRapier().then((R) => new CityPhysics(R, this.o.data)), loader.loadAsync(this.model)]);
    // the engine went away while this loaded (the dev double mount does it)
    if (this.disposed) {
      if (!shared) physics.dispose();
      return;
    }

    // the ground is the city's (city/terrain.ts); set it here too, should the walk begin before it is built
    setTerrain(this.o.data);
    const R = physics.R;
    this.R = R;
    this.physics = physics;
    const world = this.physics.world;
    this.body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(SPAWN.x, groundAt(SPAWN.x, SPAWN.z) + HEIGHT / 2, SPAWN.z));
    this.collider = world.createCollider(R.ColliderDesc.capsule(HALF, RADIUS), this.body);
    const c = world.createCharacterController(SKIN);
    c.setUp({ x: 0, y: 1, z: 0 });
    c.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    c.setMinSlopeSlideAngle((30 * Math.PI) / 180);
    // kerbs and a flight's risers (city/terrain.ts `stairs`, 16 cm or so); nothing in the town is a taller
    // step than that now the bridges' decks meet the ground where they land
    c.enableAutostep(0.5, 0.2, false);
    // down kerbs and slopes: standing, the body is held to the ground by this, not by gravity (see `move`)
    c.enableSnapToGround(0.35);
    c.setSlideEnabled(true);
    this.controller = c;
    this.camBall = new R.Ball(CAM_RADIUS);
    this.hit = new R.CharacterCollision();

    this.figure(gltf.scene, gltf.animations);
    const cal = Object.entries(this.clips)
      .map(([k, c]) => `${k} ${c.speed ? c.speed.toFixed(2) + " m/s, " : ""}feet ${c.feet.toFixed(3)} m, ${c.duration.toFixed(2)} s`)
      .join("; ");
    console.info(`[walker] ${this.name} (${this.model}) ready in ${(performance.now() - t0).toFixed(0)} ms (${this.figureHeight.toFixed(2)} m; ${cal}); colliders ${this.physics.stats.colliders} built in ${this.physics.stats.ms.toFixed(1)} ms`);
  }

  /** Dress the Mixamo figure for this renderer and set its clips up. */
  private figure(scene: THREE.Object3D, clips: THREE.AnimationClip[]) {
    const { casters, height } = dressFigure(scene, this.o.prepare, this.mats);
    this.root.add(scene);
    // the figure and its shadow, into the cascades it can be seen in: the nearest, as a rule
    this.unlimit = this.o.limitShadow?.(this.root, 6, casters) ?? null;
    this.figureHeight = height;

    this.mixer = new THREE.AnimationMixer(scene);
    this.leftFoot = findBone(scene, "LeftFoot");
    this.rightFoot = findBone(scene, "RightFoot");
    this.emotes = new Emotes(scene);
    const { byName, heldJump } = figureClips(scene, clips);
    this.heldJump = heldJump;
    for (const [name, clip] of byName) this.actions.set(name, playClip(this.mixer, name, clip));

    Object.assign(this.clips, measureClips(scene, this.mixer, this.actions, (v) => this.root.worldToLocal(v)));
    for (const [name, a] of this.actions) a.setEffectiveWeight(this.weights[name]);
    if (this.clips.walk?.speed) this.walkSpeed = this.clips.walk.speed;
    if (this.clips.run?.speed) this.runSpeed = this.clips.run.speed;
    this.nameTag();
  }

  /** each clip as measured on the figure: its ground speed (walk, run) and its feet's lowest point, m */
  private readonly clips: Partial<Record<Clip, { speed: number; feet: number; duration: number }>> = {};
  private walkSpeed = CLIP_WALK_SPEED;
  private runSpeed = CLIP_RUN_SPEED;

  private unlimit: (() => void) | null = null;

  private spawn(at: THREE.Vector3) {
    this.pos.copy(at);
    this.safe.copy(at);
    this.vel.set(0, 0, 0);
    this.grounded = false;
    this.groundSpeed = 0;
    this.turnRate = 0;
    this.landT = Infinity;
    this.place();
    this.body!.setTranslation(this.next, true);
    this.eye.set(at.x, at.y + EYE, at.z);
  }

  /** `next` = the capsule centre for the feet at `pos` */
  private place() {
    this.next.x = this.pos.x;
    this.next.y = this.pos.y + HEIGHT / 2;
    this.next.z = this.pos.z;
  }

  /** off, but standing where he was left, idling (`exit(true)`) */
  private standing = false;

  update(dtMs: number) {
    if (this.state !== "on") {
      // left standing on the map: he breathes, and nothing else
      if (this.standing) this.animate(Math.min(dtMs / 1000, 1 / 20));
      return;
    }
    const dt = Math.min(dtMs / 1000, 1 / 20);
    this.move(dt);
    this.animate(dt);
    this.follow(dt);
  }

  private move(dt: number) {
    const k = this.keys;
    const fwd = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const side = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const run = k.has("ShiftLeft") || k.has("ShiftRight");
    // the camera looks along -(sin yaw, cos yaw); right is (cos yaw, -sin yaw)
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    this.wish.set(-sy * fwd + cy * side, 0, -cy * fwd - sy * side);
    const len = this.wish.length();
    if (len > 0) this.wish.multiplyScalar((run ? RUN_SPEED : WALK_SPEED) / len);
    // a step, or a jump, stands him up
    if (this.sitting && (len > 0 || this.sinceJumpPressed === 0)) this.sitting = false;

    const a = 1 - Math.exp(-(this.grounded ? ACCEL_GROUND : ACCEL_AIR) * dt);
    this.vel.x += (this.wish.x - this.vel.x) * a;
    this.vel.z += (this.wish.z - this.vel.z) * a;

    this.sinceJumpPressed += dt;
    this.sinceGround = this.grounded ? 0 : this.sinceGround + dt;
    if (this.sinceJumpPressed < JUMP_GRACE && this.sinceGround < JUMP_GRACE && this.vel.y <= 0.01) {
      this.vel.y = JUMP_SPEED;
      this.sinceJumpPressed = Infinity;
      this.sinceGround = JUMP_GRACE;
      this.airTime = 0;
    }
    // Gravity only in the air. Standing, a fall of a few millimetres a frame (g dt²) is shorter than the
    // controller's skin: the cast finds nothing within it, the capsule steps inside its own offset, and
    // after a few such frames it rests in the ground. A cast that starts in contact goes nowhere, and he
    // froze mid-stride for a frame every few seconds. On the ground he is held by snap-to-ground instead,
    // which also takes him down kerbs and slopes; off an edge nothing snaps, `grounded` goes, and he falls.
    if (!this.grounded || this.vel.y > 0) this.vel.y -= GRAVITY * dt;
    else this.vel.y = 0;

    this.desired.x = this.vel.x * dt;
    this.desired.y = this.vel.y * dt;
    this.desired.z = this.vel.z * dt;
    const c = this.controller!;
    c.computeColliderMovement(this.collider!, this.desired);
    c.computedMovement(this.moved);
    this.grounded = c.computedGrounded();
    this.pos.x += this.moved.x;
    this.pos.y += this.moved.y;
    this.pos.z += this.moved.z;
    // what a wall took away from the step is taken from the velocity too, so he slides along it rather than
    // pressing on into it (and the legs slow to match); the floor's contacts are left to the controller
    for (let i = 0, n = c.numComputedCollisions(); i < n; i++) {
      const hit = c.computedCollision(i, this.hit);
      if (!hit || Math.abs(hit.normal1.y) > 0.7) continue;
      const into = this.vel.x * hit.normal1.x + this.vel.z * hit.normal1.z;
      if (into < 0) {
        this.vel.x -= into * hit.normal1.x;
        this.vel.z -= into * hit.normal1.z;
      }
    }
    // down after a fall or a jump: the knees take it, harder the faster he came down, and it costs a little way
    if (this.grounded && this.airTime > LAND_MIN) {
      this.landT = 0;
      this.o.onStep?.(this.pos, this.groundSpeed, 0, true);
      this.landHard = THREE.MathUtils.clamp(-this.vel.y / 12, 0.35, 1);
      const keep = 1 - 0.2 * this.landHard;
      this.vel.x *= keep;
      this.vel.z *= keep;
    }
    if (this.grounded && this.vel.y < 0) this.vel.y = 0;
    this.groundSpeed += (Math.hypot(this.moved.x, this.moved.z) / Math.max(dt, 1e-3) - this.groundSpeed) * (1 - Math.exp(-20 * dt));
    // a head against something above ends the rise
    if (this.vel.y > 0 && this.moved.y < this.desired.y * 0.5) this.vel.y = 0;
    if (this.grounded) this.airTime = 0;
    else this.airTime += dt;

    if (this.grounded && this.pos.y > groundAt(this.pos.x, this.pos.z) - 0.2) this.safe.copy(this.pos);
    if (this.pos.y < WATER_Y) {
      // in the harbour: back onto the last stone he stood on, a step back from the edge he left by
      this.off.set(this.vel.x, 0, this.vel.z);
      if (this.off.lengthSq() > 1e-4) this.safe.addScaledVector(this.off.normalize(), -1.2);
      this.spawn(this.safe);
      this.respawns++;
      return;
    }

    this.place();
    this.body!.setNextKinematicTranslation(this.next);
    this.physics!.world.timestep = dt;
    this.physics!.world.step();
  }

  private animate(dt: number) {
    // the legs go at the speed the body really covers the ground, walls and all, not the speed asked for
    const speed = this.groundSpeed;
    // Turn towards where he is going, the short way round: the rate of turn winds up towards one
    // proportional to what is left (capped at TURN_MAX), so a turn eases in and settles, never snaps.
    let rate = 0;
    if (Math.hypot(this.vel.x, this.vel.z) > 0.15) {
      let d = Math.atan2(this.vel.x, this.vel.z) - this.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      rate = THREE.MathUtils.clamp(d * 8, -TURN_MAX, TURN_MAX);
    }
    this.turnRate += (rate - this.turnRate) * (1 - Math.exp(-TURN_ACCEL * dt));
    this.facing += this.turnRate * dt;
    this.facing = Math.atan2(Math.sin(this.facing), Math.cos(this.facing));
    this.root.position.copy(this.pos);
    this.root.position.y += FIGURE_LIFT;
    this.root.rotation.y = this.facing;
    if (!this.mixer) return;

    // the airborne test waits a moment, so a step down a kerb is not a jump
    const air = !this.grounded && (this.airTime > 0.12 || this.vel.y > 0.5);
    this.landT += dt;
    const u = this.landT / LAND_TIME;
    // the landing's weight: all of it at touch-down (as much as the fall was hard), gone by LAND_TIME
    // (with no jump of its own the figure has no landing to play: the camera's dip and the lost speed carry it)
    const land = !air && u < 1 && !this.heldJump ? this.landHard * (1 - u * u) : 0;
    // G stood still starts the dance; any step, jump or fall ends it. A figure with a dance clip plays it;
    // without one the dance is posed by hand (actors/emotes.ts), as the sit and the wave always are.
    if (this.dancing && (this.wish.lengthSq() > 0 || air)) this.dancing = false;
    const danceClip = this.actions.has("dance");
    const dance = this.dancing && danceClip ? 1 : 0;
    const moving = THREE.MathUtils.clamp(speed / 0.5, 0, 1);
    const runW = THREE.MathUtils.clamp((speed - WALK_SPEED) / (RUN_SPEED - WALK_SPEED), 0, 1);
    const w = this.weights;
    const target: Record<Clip, number> = TARGET;
    target.jump = air ? 1 : land;
    target.dance = dance * (1 - target.jump);
    const ground = 1 - target.jump - target.dance;
    target.idle = ground * (1 - moving);
    target.walk = ground * moving * (1 - runW);
    target.run = ground * moving * runW;
    const blend = 1 - Math.exp(-(air || land > 0 ? 14 : 9) * dt);
    for (const [name, action] of this.actions) {
      w[name] += (target[name] - w[name]) * blend;
      action.setEffectiveWeight(w[name]);
    }

    // one phase for both gaits: cycles per second is ground speed over the blended stride
    const walk = this.actions.get("walk");
    const runA = this.actions.get("run");
    if (walk && runA) {
      const wd = walk.getClip().duration;
      const rd = runA.getClip().duration;
      const stride = THREE.MathUtils.lerp(this.walkSpeed * wd, this.runSpeed * rd, runW);
      const previous = Math.floor(this.phase * 2);
      this.phase = (this.phase + (speed / stride) * dt) % 1;
      const foot = Math.floor(this.phase * 2);
      if (foot !== previous && this.grounded && speed > 0.3 && this.landT > 0.14) this.o.onStep?.(this.pos, speed, foot, false);
      walk.time = this.phase * wd;
      runA.time = this.phase * rd;
    }
    const jump = this.actions.get("jump");
    if (jump) {
      if (air && this.heldJump) {
        // no jump of its own: a stride of the run, held, the legs apart as if in a leap
        jump.time = jump.getClip().duration * HELD_STRIDE;
      } else if (air) {
        // the jump's flight, stretched over the time up: a guess from the rise at take-off, then held at the landing pose
        const flight = (2 * JUMP_SPEED) / GRAVITY;
        jump.time = jump.getClip().duration * (JUMP_FROM + (JUMP_TO - JUMP_FROM) * THREE.MathUtils.clamp(this.airTime / flight, 0, 1));
      } else if (land > 0) {
        // down again: the clip's own landing, the knees taking the weight, over the legs as they walk on
        jump.time = jump.getClip().duration * (JUMP_TO + (1 - JUMP_TO) * LAND_CLIP * Math.min(u, 1));
      }
    }
    // the emotes over the clips: the bones the mixer leaves alone go back first, so nothing accumulates
    this.emotes?.restore();
    this.mixer.update(dt);
    if (this.emotes) {
      const off = this.emotes.update(dt, this.sitting, this.dancing && !danceClip);
      this.root.position.y -= off.drop;
      if (off.forward) this.root.translateZ(off.forward);
      this.root.rotation.y += off.turn;
    }
  }

  private follow(dt: number) {
    const cam = this.o.camera;
    // the eye trails his height a little, so a kerb or a landing does not jolt the view
    this.eye.x = this.pos.x;
    this.eye.z = this.pos.z;
    // and on a landing it dips with his knees, a few centimetres, and comes back up
    const dip = this.landT < LAND_TIME ? 0.14 * this.landHard * Math.sin((Math.PI * this.landT) / LAND_TIME) : 0;
    const seatedDrop = this.emotes?.sitting ? this.emotes.offset.drop : 0;
    this.eye.y += (this.pos.y + EYE - seatedDrop - dip - this.eye.y) * (1 - Math.exp(-12 * dt));
    const cp = Math.cos(this.pitch);
    this.off.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);

    // back from his head towards where the camera wants to be, stopping short of the first wall
    let reach = this.dist;
    this.castFrom.x = this.eye.x;
    this.castFrom.y = this.eye.y;
    this.castFrom.z = this.eye.z;
    this.castDir.x = this.off.x;
    this.castDir.y = this.off.y;
    this.castDir.z = this.off.z;
    const hit = this.physics!.world.castShape(this.castFrom, Walker.NO_ROT, this.castDir, this.camBall!, 0, this.dist, false, undefined, CAMERA_CAST, this.collider!);
    if (hit) reach = Math.max(0.3, hit.time_of_impact - 0.05);
    // in at once when a wall comes between, out again gently
    this.camDist = reach < this.camDist ? reach : this.camDist + (reach - this.camDist) * (1 - Math.exp(-4 * dt));
    cam.position.copy(this.eye).addScaledVector(this.off, this.camDist);
    cam.lookAt(this.eye);
    // backed against a wall the camera comes into the head: the figure fades out (hashed, so no blending and
    // no shader switch) rather than fill the screen with an ear, and is gone before the camera is inside it
    const fade = THREE.MathUtils.smoothstep(this.camDist, 0.45, 1.05);
    this.root.visible = fade > 0.02;
    if (fade !== this.fade) {
      this.fade = fade;
      for (const m of this.mats) m.opacity = fade;
    }
    // the name, once the camera is far enough back to see the figure among others (or someone says there are others)
    if (this.tag) {
      // (and never in a photo)
      const show = this.photo ? 0 : Math.max(THREE.MathUtils.smoothstep(this.camDist, 4.5, 7.5), this.company ? 1 : 0);
      this.tagOpacity += (show - this.tagOpacity) * (1 - Math.exp(-6 * dt));
      (this.tag.material as THREE.SpriteMaterial).opacity = this.tagOpacity * fade;
    }
  }

  /** how far faded in the figure is (see `follow`), and the materials that fade */
  private fade = 1;
  private readonly mats: THREE.MeshStandardMaterial[] = [];
  private tag: THREE.Sprite | null = null;
  private tagOpacity = 0;
  /**
   * Others about (the crowd sets this): the name shows whatever the camera's
   * distance, so among strangers you can tell which one is you.
   */
  company = false;

  /** the name on a small label over the head, facing the camera, drawn over nothing it should not be */
  private nameTag() {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 64;
    const g = c.getContext("2d");
    if (!g) return;
    g.font = "600 34px system-ui, -apple-system, 'Segoe UI', sans-serif";
    const w = Math.min(g.measureText(this.name).width + 36, 252);
    g.fillStyle = "rgba(14, 16, 20, 0.62)";
    g.beginPath();
    g.roundRect((256 - w) / 2, 8, w, 48, 24);
    g.fill();
    g.fillStyle = "#f4f1ea";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(this.name, 128, 33);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map, transparent: true, opacity: 0, depthWrite: false, fog: false, toneMapped: false });
    mat.name = "walker-name";
    const tag = new THREE.Sprite(mat);
    tag.name = "walker:name";
    tag.scale.set(0.9, 0.225, 1);
    tag.position.y = (this.figureHeight || HEIGHT) + 0.2;
    // it is drawn from the first frame, at nothing, so its shader is compiled while the figure loads, not when it first shows
    tag.renderOrder = 10;
    this.root.add(tag);
    this.tag = tag;
  }

  // ---- input -------------------------------------------------------------

  private listen(on: boolean) {
    const f = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
    const c = on ? this.o.canvas.addEventListener.bind(this.o.canvas) : this.o.canvas.removeEventListener.bind(this.o.canvas);
    f("keydown", this.onKeyDown);
    f("keyup", this.onKeyUp);
    f("blur", this.onBlur);
    f("pointermove", this.onPointerMove);
    f("pointerup", this.onPointerUp);
    c("pointerdown", this.onPointerDown);
    c("contextmenu", this.onContextMenu);
    c("wheel", this.onWheel, { passive: false } as AddEventListenerOptions);
  }

  private static readonly HANDLED = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "ShiftLeft", "ShiftRight", "KeyG", "Digit1", "Digit2", "KeyH"]);

  /** the chat box has the keyboard (the engine's `setTyping`): every key is left to it */
  private typing = false;
  setTyping(on: boolean) {
    this.typing = on;
    if (on) this.keys.clear();
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (this.typing || isTyping(e)) return;
    if (!Walker.HANDLED.has(e.code)) return;
    e.preventDefault();
    if (e.code === "Space" && !e.repeat) this.sinceJumpPressed = 0;
    // the emotes and photo mode: one press each, never held
    if (e.code === "KeyG" || e.code === "Digit1" || e.code === "Digit2" || e.code === "KeyH") {
      if (e.repeat) return;
      if (e.code === "KeyG") this.dance();
      else if (e.code === "Digit1") this.wave();
      else if (e.code === "Digit2") this.sit();
      else this.setPhoto();
      return;
    }
    this.keys.add(e.code);
  };
  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };
  private readonly onBlur = () => {
    this.keys.clear();
    this.dragging = false;
  };
  private readonly onPointerDown = (e: PointerEvent) => {
    // in photo mode the right button orbits too, without taking the mouse
    if (e.button === 2 && this.photo) {
      this.dragging = true;
      return;
    }
    if (e.button !== 0) return;
    const locked = document.pointerLockElement === this.o.canvas;
    // with the cursor free, a click may land on something (another's name tag): then it is not a grab
    if (!locked && !this.typing && this.o.onClick) {
      const r = this.o.canvas.getBoundingClientRect();
      if (this.o.onClick(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)) return;
    }
    this.dragging = true;
    // a click takes the mouse, as a game does; Esc gives it back
    if (!locked) this.o.canvas.requestPointerLock?.()?.catch?.(() => {});
  };
  private readonly onContextMenu = (e: Event) => {
    if (this.photo) e.preventDefault();
  };
  private readonly onPointerUp = () => (this.dragging = false);
  private readonly onPointerMove = (e: PointerEvent) => {
    if (document.pointerLockElement !== this.o.canvas && !this.dragging) return;
    this.yaw -= e.movementX * LOOK_SPEED;
    this.pitch = THREE.MathUtils.clamp(this.pitch + e.movementY * LOOK_SPEED, PITCH_MIN, PITCH_MAX);
  };
  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.dist = THREE.MathUtils.clamp(this.dist * Math.exp(e.deltaY * 0.001), this.photo ? CAM_MIN_PHOTO : CAM_MIN, CAM_MAX);
  };

  /** G: dance on the spot — the figure's `dance` clip from its start, or the bob posed by hand — until the player moves; G again stops. */
  dance(on = !this.dancing) {
    if (this.state !== "on") return;
    if (on && (this.groundSpeed > 0.25 || !this.grounded)) return;
    const a = this.actions.get("dance");
    if (on && !this.dancing && a) a.time = 0;
    this.dancing = on;
    if (on) this.sitting = false;
  }

  /** 1 (or a click on someone's name): a wave, over whatever he is doing. */
  wave() {
    if (this.state !== "on") return;
    this.emotes?.wave();
  }

  /**
   * 2, standing still: sit down — on the nearest bench or kerb within reach
   * (`sitSpot`), set down on it and turned the way it faces, or on the ground
   * where he stands — until a step or a jump stands him up; 2 again does too.
   */
  sit(on = !this.sitting) {
    if (this.state !== "on" || !this.emotes) return;
    if (!on) {
      this.sitting = false;
      return;
    }
    if (this.groundSpeed > 0.25 || !this.grounded) return;
    const spot = this.o.sitSpot?.(this.pos.x, this.pos.z);
    this.emotes.seat = spot?.kind ?? "ground";
    if (spot) {
      this.spawn(new THREE.Vector3(spot.x, groundAt(spot.x, spot.z) + 0.05, spot.z));
      this.facing = spot.facing;
      this.turnRate = 0;
    }
    this.sitting = true;
    this.dancing = false;
  }

  /** H: photo mode on or off. The HUD hears of it on the window (`gamlastan:photo`, `detail: { on }`). */
  setPhoto(on = !this.photo) {
    if (this.photo === on) return;
    this.photo = on;
    // back out of a photo's close-up, to where the camera may normally be
    if (!on) this.dist = Math.max(this.dist, CAM_MIN);
    window.dispatchEvent(new CustomEvent("gamlastan:photo", { detail: { on } }));
  }

  get seated() {
    return this.sitting;
  }

  get photoMode() {
    return this.photo;
  }

  /** where his feet are, this frame (read only: the ear the others' chat is judged against) */
  get feet(): { readonly x: number; readonly y: number; readonly z: number } {
    return this.pos;
  }

  /** Follow each animated foot independently for contact shadows. */
  footPositions(left: THREE.Vector3, right: THREE.Vector3) {
    (this.leftFoot ?? this.root).getWorldPosition(left);
    (this.rightFoot ?? this.root).getWorldPosition(right);
  }

  /** Turn the camera by hand (the capture scripts: pointer lock does not exist headless). */
  look(yaw: number, pitch?: number) {
    this.yaw = yaw;
    if (pitch !== undefined) this.pitch = THREE.MathUtils.clamp(pitch, PITCH_MIN, PITCH_MAX);
  }

  /** Set the walker down somewhere else on the ground (the capture scripts: a quay, a lane). */
  teleport(x: number, z: number) {
    if (this.state === "on") this.spawn(new THREE.Vector3(x, groundAt(x, z) + 0.05, z));
  }

  /** For the capture scripts (`window.__engine.walker`): where the walker is and what it is doing. */
  get info(): WalkerInfo {
    let clip: Clip = "idle";
    for (const k of Object.keys(this.weights) as Clip[]) if (this.weights[k] > this.weights[clip]) clip = k;
    // the emote over the clip, as the room should hear it; in the air the jump wins
    const anim: Pose = this.sitting ? "sit" : clip !== "jump" && this.emotes?.waving ? "wave" : this.dancing ? "dance" : clip;
    return {
      name: this.name,
      model: this.model,
      clips: this.clips,
      state: this.state,
      position: [this.pos.x, this.pos.y, this.pos.z],
      velocity: [this.vel.x, this.vel.y, this.vel.z],
      grounded: this.grounded,
      anim,
      weights: { ...this.weights },
      facing: this.facing,
      cameraDistance: this.camDist,
      respawns: this.respawns,
      physics: this.physics?.stats ?? null,
      figureHeight: this.figureHeight,
    };
  }

  dispose() {
    this.disposed = true;
    this.unlimit?.();
    this.state = "off";
    this.listen(false);
    this.mixer?.stopAllAction();
    if (this.tag) {
      (this.tag.material as THREE.SpriteMaterial).map?.dispose();
      (this.tag.material as THREE.SpriteMaterial).dispose();
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const m = mesh.material as THREE.MeshStandardMaterial;
      for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) t?.dispose();
      m.dispose();
    });
    this.root.removeFromParent();
    // a shared world is the engine's to free
    if (!this.o.physics) this.physics?.dispose();
  }
}


// ---- shared with the other players (actors/others.ts) ----------------------

/**
 * Dress a Mixamo figure for this renderer: opaque, front-sided, no metal; its
 * meshes never frustum-culled and casting shadows (but for the eyelashes).
 * Every material it touches goes into `mats`. Returns the shadow casters and
 * the figure's height, top to toe.
 */
export function dressFigure(scene: THREE.Object3D, prepare: (m: THREE.Material) => void, mats: THREE.MeshStandardMaterial[]): { casters: THREE.Object3D[]; height: number } {
  const seen = new Set<THREE.Material>();
  const casters: THREE.Object3D[] = [];
  scene.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    if (!mesh.isMesh) return;
    // eyelashes throw no shadow anyone could see
    mesh.castShadow = !/eyelash/i.test(mesh.name);
    if (mesh.castShadow) casters.push(mesh);
    mesh.receiveShadow = true;
    // a figure near the camera: culling a skinned mesh by its bind-pose bounds only ever gets it wrong
    mesh.frustumCulled = false;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (seen.has(mat)) return;
    seen.add(mat);
    // Mixamo exports everything blended, double-sided and half metal: a person is cloth and skin, drawn opaque
    mat.transparent = false;
    mat.depthWrite = true;
    // faded by a hash of its opacity when the camera comes too close (`follow`): opaque at 1, no blending ever
    mat.alphaHash = true;
    mats.push(mat);
    mat.metalness = 0;
    mat.metalnessMap = null;
    if (mat.name.includes("hair")) {
      mat.alphaTest = 0.5;
      mat.side = THREE.DoubleSide;
    } else mat.side = THREE.FrontSide;
    mat.needsUpdate = true;
    prepare(mat);
  });
  const height = new THREE.Box3().setFromObject(scene).getSize(new THREE.Vector3()).y;
  return { casters, height };
}

/** The rig's bone by its Mixamo name, whatever prefix this export gave it (`mixamorig12Hips`, `mixamorig1:Hips`…). */
export function findBone(scene: THREE.Object3D, name: string): THREE.Object3D | undefined {
  let found: THREE.Object3D | undefined;
  scene.traverse((o) => {
    if (!found && o.name.endsWith(name)) found = o;
  });
  return found;
}

/**
 * A figure's clips, put right and filled in: the hips in metres (`fixHips`),
 * the run standing in for a missing walk, and a stride of the run for a
 * missing jump (`heldJump`). Only the five clips a figure can play are kept.
 * The clips are changed in place: do it once per file, not per clone.
 */
export function figureClips(scene: THREE.Object3D, clips: THREE.AnimationClip[]): { byName: Map<Clip, THREE.AnimationClip>; heldJump: boolean } {
  const hips = findBone(scene, "Hips");
  if (hips) {
    const metres = hipsInMetres(clips, hips.position);
    for (const clip of clips) fixHips(clip, hips.position, clip.name === "jump", metres);
  }
  // A figure may come without a walk or a jump: the run stands in for the walk — slowed to the walking
  // pace by the shared phase, so the feet still keep to the ground — and a stride of the run, held, for
  // the flight.
  const named = new Map(clips.map((c) => [c.name, c]));
  const run = named.get("run");
  if (run && !named.has("walk")) named.set("walk", Object.assign(run.clone(), { name: "walk" }));
  const heldJump = !named.has("jump") && !!run;
  if (run && heldJump) named.set("jump", Object.assign(run.clone(), { name: "jump" }));
  const byName = new Map<Clip, THREE.AnimationClip>();
  for (const [n, clip] of named) if (n in TARGET) byName.set(n as Clip, clip);
  return { byName, heldJump };
}

/**
 * Start a clip on a mixer, weightless but for the idle. The locomotion and the
 * jump are posed by hand (their `time` set every frame), not run by the
 * mixer's clock; the idle and the dance play on their own.
 */
export function playClip(mixer: THREE.AnimationMixer, name: Clip, clip: THREE.AnimationClip): THREE.AnimationAction {
  const a = mixer.clipAction(clip);
  a.play();
  a.setEffectiveWeight(name === "idle" ? 1 : 0);
  if (name !== "idle" && name !== "dance") a.timeScale = 0;
  return a;
}

export type ClipMeasure = { speed: number; feet: number; duration: number };

/**
 * Measure each clip on the figure itself: how low its feet reach (they should
 * touch y = 0 — a figure whose hips are in the wrong units floats or sinks),
 * and, for the walk and the run, the ground speed the clip was made at: a
 * planted foot slides back under the hips at exactly that speed. Sampled at
 * 90 poses a cycle, the speed is the median of the foot's backward speed
 * over the frames it is within 3 cm of its lowest. `toLocal` takes a world
 * point into the figure's own frame. The actions' weights are left as the
 * last clip measured: set them back after.
 */
export function measureClips(scene: THREE.Object3D, mixer: THREE.AnimationMixer, actions: Map<Clip, THREE.AnimationAction>, toLocal: (v: THREE.Vector3) => void): Partial<Record<Clip, ClipMeasure>> {
  const feet = [findBone(scene, "LeftToeBase") ?? findBone(scene, "LeftFoot"), findBone(scene, "RightToeBase") ?? findBone(scene, "RightFoot")];
  const out: Partial<Record<Clip, ClipMeasure>> = {};
  const v = new THREE.Vector3();
  const N = 90;
  for (const [name, a] of actions) {
    const d = a.getClip().duration;
    for (const [other, b] of actions) b.setEffectiveWeight(other === name ? 1 : 0);
    const track: { y: number; z: number }[][] = feet.map(() => []);
    let low = Infinity;
    for (let i = 0; i < N; i++) {
      a.time = (i / N) * d;
      mixer.update(0);
      scene.updateMatrixWorld(true);
      feet.forEach((f, k) => {
        if (!f) return;
        f.getWorldPosition(v);
        toLocal(v);
        track[k]!.push({ y: v.y, z: v.z });
        low = Math.min(low, v.y);
      });
    }
    let speed = 0;
    if (name === "walk" || name === "run") {
      const rates: number[] = [];
      for (const t of track) {
        if (!t.length) continue;
        const min = Math.min(...t.map((p) => p.y));
        for (let i = 1; i < t.length; i++)
          if (t[i]!.y < min + 0.03 && t[i - 1]!.y < min + 0.03) rates.push(-(t[i]!.z - t[i - 1]!.z) / (d / N));
      }
      rates.sort((x, y) => x - y);
      const m = rates[rates.length >> 1] ?? 0;
      // a sane gait only: a failed measure keeps the stock figure's speeds
      if (m > 0.5 && m < 8) speed = m;
    }
    out[name] = { speed, feet: low, duration: d };
  }
  return out;
}

/** the stock walker's clip speeds, m/s, for a figure whose own could not be measured (`measureClips`) */
export const STOCK_CLIP_SPEEDS = { walk: CLIP_WALK_SPEED, run: CLIP_RUN_SPEED };
/** the walker's gait speeds, m/s: where the walk blends into the run */
export const GAIT = { walk: WALK_SPEED, run: RUN_SPEED };
/** the moment of a jump's flight held in the air by a figure of its own (`JUMP_FROM`..`JUMP_TO` of the clip), and of a held run stride */
export const JUMP_POSE = { from: JUMP_FROM, to: JUMP_TO, heldStride: HELD_STRIDE };

/**
 * Put the hips back where the figure stands.
 *
 * Mixamo's clips carry the hips' translation as its centimetres, and as an
 * offset from the rest pose rather than a position: taken as metres the figure
 * sank seven metres into Stortorget on every stride (a walk's bob is -7..0 in
 * the file). Every channel that moves is turned into rest + offset / 100; a
 * channel the root-motion strip pinned to its rest value (walk and run's x and
 * z) is left alone. Measured after the fix, the soles touch y = 0 through the
 * whole walk and run cycles.
 *
 * Other exports already key the hips as a position in metres, and are left as
 * they are: which a file is, is read from its clips (`hipsInMetres`).
 *
 * The jump carries its own flight — the hips rise half a metre as the feet
 * leave the ground — which the physics already provides, so its rise is cut
 * off at the standing height: in the air the legs tuck under a body the
 * capsule carries.
 */
function fixHips(clip: THREE.AnimationClip, rest: THREE.Vector3, flat: boolean, metres: boolean) {
  const track = hipsTrack(clip);
  if (!track) return;
  const v = track.values;
  const restAt = [rest.x, rest.y, rest.z];
  if (metres) {
    if (flat) for (let i = 1; i < v.length; i += 3) v[i] = Math.min(v[i]!, rest.y);
    return;
  }
  for (let axis = 0; axis < 3; axis++) {
    let pinned = true;
    for (let i = axis; i < v.length; i += 3) if (Math.abs(v[i]! - restAt[axis]!) > 1e-4) pinned = false;
    if (pinned) continue;
    for (let i = axis; i < v.length; i += 3) {
      const off = v[i]! / 100;
      v[i] = restAt[axis]! + (flat && axis === 1 ? Math.min(off, 0) : off);
    }
  }
}

function hipsTrack(clip: THREE.AnimationClip) {
  return clip.tracks.find((t) => t.name.endsWith("Hips.position"));
}

/**
 * Are this file's hips keyed in metres? Only if every clip keeps them within
 * a quarter to seven quarters of the rest height. Asked of one clip the answer
 * can mislead — Mixamo's idle sways its hips by about a centimetre, which read
 * as metres is right at the rest height — but its walk dips them by -7
 * (centimetres), which no hips in metres ever do.
 */
function hipsInMetres(clips: THREE.AnimationClip[], rest: THREE.Vector3): boolean {
  for (const clip of clips) {
    const v = hipsTrack(clip)?.values;
    if (v) for (let i = 1; i < v.length; i += 3) if (v[i]! < rest.y * 0.25 || v[i]! > rest.y * 1.75) return false;
  }
  return true;
}

/** scratch for the clip weights' targets */
const TARGET: Record<Clip, number> = { idle: 0, walk: 0, run: 0, jump: 0, dance: 0 };

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}
