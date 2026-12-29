import type RAPIER_NS from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { ROAD_LIFT } from "../city/roads";
import { ASPHALT } from "../city/surface-map";
import { groundAt, terrain } from "../city/terrain";
import { WATER_Y, type CityPhysics } from "../physics/city-physics";
import { CAMERA_CAST } from "../physics/furniture";
import { world as worldUniforms } from "../render/uniforms";
import { CarAudio, type CarAudioState } from "./car-audio";
import { SkidMarks, TyreSmoke } from "./car-fx";
import { carScene, type Shape } from "./car-model";
import { Drivetrain, gripOn, rollOn } from "./drivetrain";
import type { CarSpec } from "./garage";

/**
 * A car to drive the real Gamla Stan in, parked on Skeppsbron.
 *
 * Which car is the garage's to say (actors/garage.ts, world/cars.json): a
 * glTF, or one the engine makes itself (actors/car-model.ts), with its data
 * sheet. A glTF is in metres, Y up, facing +z, with its wheels in groups named
 * for their axle (see `dress`); one that is not says how to turn it into that.
 * `change` swaps one car for another where it stands (`G`).
 *
 * Getting in: walk up to it (`P`) and press `E` (or `F`) within `REACH`
 * metres; `E` again stops the car and lets you out by the driver's door.
 * `C` from the map, or `?drive=1`, puts you straight in the driver's seat.
 * W/S or ↑/↓ drive and brake (and reverse, once stopped), A/D or ←/→ steer,
 * Space is the handbrake, R sets the car back on its wheels, M mutes. The mouse
 * drags the chase camera round the car; it swings back behind when let go.
 * The wheel (or a pinch) zooms it out, up to five times as far, or a little in.
 *
 * Drifting (see DRIFT_* below): a tap of Space with the wheel turned at speed
 * kicks the tail out; hold the throttle to keep it out, steer into the slide
 * to widen it or against it to narrow it, lift off to straighten up. The rear
 * tyres leave smoke and black marks while they slide (actors/car-fx.ts), and
 * the car is heard — engine, tyres, wind, knocks — through Web Audio
 * (actors/car-audio.ts).
 *
 * The body is Rapier's ray-cast vehicle (`DynamicRayCastVehicleController`)
 * on a dynamic chassis in the city's own physics world, the one the walker
 * walks in (physics/city-physics.ts, shared through the engine): the houses'
 * walls stop it, the islands' ground carries it up and down the hill (city/terrain.ts),
 * the bridges' decks run on from the ground where they land, and the harbour takes it if it
 * drives off a quay — from where it is set back on the last road it stood on.
 * Four wheels on raycast suspension, all four driven (a Carrera 4), the front
 * pair steered, less so the faster it goes. Physics runs at a fixed
 * `STEP` (120 Hz), a vehicle's suspension being a stiff spring that a
 * frame-rate step would make ring.
 *
 * Parked, the chassis is a fixed body: nothing simulates it, the walker walks
 * round it as round a wall, and it cannot be nudged into the harbour.
 *
 * The model's wheel groups hold both wheels of an axle each; at load they are
 * split by side (the sign of x), so each wheel spins about its own hub and each
 * front wheel steers on its own. The brake callipers steer with their wheel
 * but do not spin.
 *
 * At night (`uNight`) the head and tail lamps glow and one unshadowed spot
 * light throws the headlights' pool down the street — the only THREE light
 * the car adds. It is in the scene from the first frame, at zero until needed:
 * a light arriving with the car would recompile every shader in the city the
 * moment the walker's first steps load it, and turning the lamps on never
 * recompiles one either.
 *
 * The model comes as 53 meshes, and every one was a draw in the view and
 * another in each shadow cascade. At load the body is merged by material
 * (`merge`, a dozen meshes), only the tyres of the wheels cast, and the whole
 * car casts only into the cascades it can be seen in (`limitShadow`).
 *
 * What moves it is its data sheet (actors/drivetrain.ts): an engine with a
 * torque curve through a gearbox that changes by itself, on the wheels it
 * drives; and what holds it is the road under each wheel — asphalt, setts, a
 * pavement or a lawn, dry, wet or under snow. A road tyre's grip, not a race
 * car's: it brakes from 50 in some ten metres in the dry and twice that on
 * wet setts, and the wheel turns no further than the tyres could follow.
 */

/** the physics step, s */
const STEP = 1 / 120;
const MAX_STEPS = 6;

/** the centre of mass, in the car's frame (origin mid-car, wheels' bottom at about y = -0.63): low, for stability */
const COM = { x: 0, y: -0.26, z: -0.1 };
/** where a model's wheels touch the road, in its own frame */
const FLOOR = -0.63;
const HALF_Y_AT = 0.02;

/**
 * suspension. Rapier (as Bullet) scales the spring by the chassis' mass: a
 * stiffness of 40 is 40 m/s² per metre of compression, so a quarter of the
 * car's weight settles each spring by g / 4 / 40 ≈ 6 cm (`SAG`), and the
 * body's natural bounce is about 1 Hz — a road car's.
 */
const SUSP_REST = 0.24;
const SUSP_TRAVEL = 0.2;
const SUSP_STIFFNESS = 40;
const SUSP_COMPRESSION = 3.2;
const SUSP_RELAXATION = 4.2;
const SUSP_MAX_FORCE = 50_000;
/** how far the springs settle under the car's weight at rest: the wheels are hung this much higher, so they sit where the model has them */
const SAG = 0.06;

const SIDE_STIFFNESS = 1.0;

/**
 * Drifting: arcade, not simulation. The rear tyres' lateral grip is a single
 * number, `rearGrip` (×SIDE_STIFFNESS), that drops fast and comes back slowly:
 *
 * - the handbrake at speed drops it to DRIFT_GRIP_HAND: the tail steps out;
 * - once sliding (the slip angle past DRIFT_BETA), throttle holds it at
 *   DRIFT_GRIP_HOLD: the drift is sustained on the gas, and lifting off lets
 *   the grip come back over a second or so (GRIP_RECOVER) — a smooth catch, not
 *   a snap;
 * - full throttle with the wheel turned above POWER_SPEED loosens it to
 *   DRIFT_GRIP_POWER: a little power oversteer.
 *
 * With the tail out, a yaw assist makes it catchable on a keyboard: on the
 * throttle the slip angle is held near DRIFT_ANGLE — wider steering into the
 * slide, narrower countersteering — by pulling the car's rate of turn towards
 * the arc it is on (see `step`); and past SPIN_GUARD rad of slip a stronger
 * torque turns the nose back towards where the car is going, so it takes real
 * effort to spin. On the handbrake a kick (HAND_KICK) swings the nose the way
 * you steer, and the tail out.
 */
const DRIFT_GRIP_HAND = 0.22;
const DRIFT_GRIP_HOLD = 0.3;
const DRIFT_GRIP_POWER = 0.7;
/** grip's approach rates, 1/s: losing it, and getting it back */
const GRIP_LOSE = 12;
const GRIP_RECOVER = 1.6;
/** slip angle past which the car counts as drifting, radians (~8°) */
const DRIFT_BETA = 0.14;
const POWER_SPEED = 13;
/** the drift angle held on the throttle, radians (~29°), ± this much steering into or against the slide */
const DRIFT_ANGLE = 0.45;
const DRIFT_ANGLE_STEER = 0.2;
/** how fast the assist closes on that angle, 1/s, and how hard it pulls the yaw rate, 1/s */
const DRIFT_HOLD = 4;
const YAW_ASSIST = 20;
const SPIN_GUARD = 0.75;
const SPIN_STIFFNESS = 7;
const HAND_KICK = 4.5;
/** the push along the direction of travel that keeps a drift on the gas from bleeding off its speed, N */
const DRIFT_PUSH = 4_500;
/** road speed lost in one physics step (1/120 s) past which it was a collision, m/s: a hard stop loses 0.1 */
const IMPACT = 1.5;
/** what a collision gives back: this much of the speed the car had into the wall, up to BOUNCE_MAX m/s */
const BOUNCE = 0.28;
const BOUNCE_MAX = 4.5;
/** the speed lost in a collision that shakes the camera as hard as it shakes, m/s; and that most, m */
const SHAKE_FULL = 14;
const SHAKE_AMPLITUDE = 0.22;

const REVERSE = 4_500;
const REVERSE_TOP = 20 / 3.6;
/** the speed the camera counts as fast, m/s */
const FAST = 100 / 3.6;
/** brake impulse per wheel per second, N */
const BRAKE = 4_200;
const HANDBRAKE = 4_500;
/** the handbrake at speed, where it only has to break the rear tyres loose */
const DRIFT_HANDBRAKE = 1_600;
/** how fast the lever is pulled and let go, 1/s */
const HAND_PULL = 16;
const HAND_RELEASE = 30;
/** air drag, N per (m/s)² */
const DRAG = 0.42;

/** steering: the wheels' lock at a standstill, radians; at speed, no more than the tyres can follow, and a little over (see `step`) */
const STEER_LOCK = 0.6;
const STEER_OVER = 1.25;
/** steering rate, 1/s (an exponential approach to what the keys ask) */
const STEER_RATE = 7;
/** Rapier's sense of steering and drive relative to ours: + steers left (towards +x), + drives forward (+z) */
const STEER_SIGN = 1;
const ENGINE_SIGN = 1;

/** the car's reflections, against the scene's own (render/sky.ts sets that low, for stone) */
const ENV_INTENSITY = 1.3;

/** the model is drawn this much above the physics: the streets' drawn surface lies this much over the islands' collider */
const VISUAL_LIFT = ROAD_LIFT;

/** how near the walker must be to get in, metres from the car's middle */
export const REACH = 3.2;

/** how far the chase camera swings with the drift angle, towards the car's direction of travel */
const DRIFT_CAMERA = 0.6;

/** chase camera */
const CAM_HEIGHT = 1.25;
const CAM_DIST = 5.4;
const CAM_DIST_FAST = 7.2;
const CAM_PITCH = 0.2;
const CAM_RADIUS = 0.25;
const FOV = 55;
const FOV_FAST = 68;
const LOOK_SPEED = 0.004;
/** the wheel's zoom on the chase distance: a multiple of it, from close in to high over the roofs */
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 5;

/**
 * Where the car waits: on Skeppsbron, the quay road along the Saltsjön, on its
 * north-running carriageway midway between two junctions and facing along it
 * (the segment (275.58, -90.73) → (263, -115.84) of OpenStreetMap way 212085595).
 */
const PARK = { x: 269.3, z: -103.3, heading: Math.atan2(263 - 275.58, -115.84 - -90.73) };

type State = "off" | "loading" | "parked" | "driving" | "leaving";

export interface CarInfo {
  state: State;
  position: [number, number, number];
  /** radians: 0 faces +z, turning towards +x */
  heading: number;
  /** which car it is (world/cars.json) */
  id: string;
  /** m/s along the car's nose (negative in reverse) */
  speed: number;
  /** 1-based; 0 in reverse */
  gear: number;
  rpm: number;
  /** the friction under the wheels, on average */
  grip: number;
  kmh: number;
  steer: number;
  wheelsInContact: number;
  /** each wheel's suspension length, m */
  suspension: number[];
  resets: number;
  splashes: number;
  fov: number;
  physicsMs: number;
  /** degrees between the nose and the direction of travel (+ sliding towards the car's left) */
  slipAngle: number;
  /** the same at the rear axle, degrees */
  rearSlipAngle: number;
  drifting: boolean;
  /** the rear tyres' lateral grip, 0..1 of normal */
  rearGrip: number;
  /** 0..1: how hard the rear tyres slide */
  slip: number;
  skidMarks: number;
  /** collisions felt (and heard) since load */
  impacts: number;
  /** the largest change of velocity in one physics step in the last frame, m/s */
  jolt: number;
  /** each drawn tyre's bottom over the ground its wheel's ray meets, m: the streets are drawn ~7 cm over it (`VISUAL_LIFT`) */
  tyreGap: number[];
  /** 0..1: the camera's shake after a knock */
  shake: number;
  smokePuffs: number;
  audio: CarAudioState;
}

export interface CarOptions {
  /** the car (actors/garage.ts) */
  spec: CarSpec;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  prepare: (m: THREE.Material) => void;
  physics: () => Promise<CityPhysics>;
  /** cast these meshes' shadows only into the cascades near `at` (render/shadows.ts `limit`) */
  limitShadow?: (at: THREE.Object3D, reach: number, casters: THREE.Object3D[]) => () => void;
  /** is (x, z) grass or earth, where a sliding tyre leaves no mark (city/soft-ground.ts) */
  soft?: (x: number, z: number) => boolean;
  /** after each physics step: whatever else in the world moves (physics/props.ts) */
  stepped?: () => void;
}

interface Wheel {
  /** the steering pivot at the hub (carries the calliper) */
  steer: THREE.Group;
  /** the spinning wheel inside it */
  spin: THREE.Group;
  /** the hub's rest position in the car's frame */
  hub: THREE.Vector3;
  radius: number;
  front: boolean;
}

export class Car {
  state: State = "off";
  readonly root = new THREE.Group();
  spec: CarSpec;
  private train!: Drivetrain;
  /** the friction under each wheel now, and its average */
  private readonly mu = [1, 1, 1, 1];
  private grip = 1;
  private half = { x: 0.9, y: 0.3, z: 2.3 };
  private braking = false;

  private R: typeof RAPIER_NS | null = null;
  private physics: CityPhysics | null = null;
  private body: RAPIER_NS.RigidBody | null = null;
  private chassis: RAPIER_NS.Collider | null = null;
  private vehicle: RAPIER_NS.DynamicRayCastVehicleController | null = null;
  private camBall: RAPIER_NS.Ball | null = null;
  private loading: Promise<void> | null = null;
  private disposed = false;

  private readonly model = new THREE.Group();
  private readonly wheels: Wheel[] = [];
  /** lamp materials, with how bright each glows at full night */
  private readonly lamps: { mat: THREE.MeshStandardMaterial; power: number; rear: boolean }[] = [];
  private readonly spot = new THREE.SpotLight(0xfff2dd, 0, 60, 0.62, 0.55, 1.2);

  // driving
  private acc = 0;
  private steer = 0;
  private speed = 0;
  private resets = 0;
  private splashes = 0;
  /** the physics' cost per frame, ms, smoothed */
  private physicsMs = 0;
  // drifting (see DRIFT_* above)
  private rearGrip = 1;
  /** radians between the nose and the way the car is going; + when it slides towards its left (+x) */
  private slipAngle = 0;
  /** the same at the rear axle: what says the tail is sliding */
  private rearSlip = 0;
  /** the axles, along the car from its centre of mass (+ ahead), m */
  private rearArm = -1.07;
  private frontArm = 1.37;
  /** 0..1: how hard the rear tyres are sliding, for the smoke, the marks and the squeal */
  private slip = 0;
  private throttle = 0;
  /** 0..1: how far the handbrake is pulled */
  private hand = 0;
  private impact = 0;
  private impacts = 0;
  private readonly lastVel = { x: 0, y: 0, z: 0 };
  /** 0..1: the camera's shake after a collision, dying away */
  private shake = 0;
  private shakeT = 0;
  /** the largest change of velocity in one physics step during the last frame, m/s: what a jolt measures */
  private jolt = 0;
  private lastJolt = 0;
  private lastTravel = 0;
  private inDrift = false;
  /** how fast the direction of travel turns, rad/s, smoothed */
  private pathRate = 0;
  private readonly right3 = new THREE.Vector3();
  private readonly contact = { x: 0, y: 0, z: 0 };
  private readonly marks = new SkidMarks(2);
  private readonly smoke = new TyreSmoke(2);
  private readonly audio = new CarAudio();
  private readonly viewport = new THREE.Vector2();
  private readonly keys = new Set<string>();
  private readonly safe = { x: PARK.x, z: PARK.z, heading: PARK.heading, y: 0 };
  private sinceSafe = 0;
  private leaving: ((at: { door: THREE.Vector3; heading: number; fov: number }) => void) | null = null;

  // camera
  private camYaw = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private sinceLook = 99;
  private camDist = CAM_DIST;
  /** the wheel's multiple of the chase distance; kept from one drive to the next */
  private zoom = 1;
  private dragging = false;
  private orbitFov = 35;
  private readonly target = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  // scratch
  private readonly q = new THREE.Quaternion();
  private readonly fwd = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  private readonly force = { x: 0, y: 0, z: 0 };
  private readonly castFrom = { x: 0, y: 0, z: 0 };
  private readonly castDir = { x: 0, y: 0, z: 0 };
  private static readonly NO_ROT = { x: 0, y: 0, z: 0, w: 1 };

  constructor(private readonly o: CarOptions) {
    this.spec = o.spec;
    this.root.name = "car";
    // the root (and the spot light in it) is in the scene from the start; the model shows once loaded
    this.model.visible = false;
    this.model.position.y = VISUAL_LIFT;
    this.root.add(this.model);
    // the headlights' throw: from the nose, aimed down the road ~25 m ahead
    this.spot.position.set(0, 0.05, 2.1);
    this.spot.target.position.set(0, -0.9, 16);
    this.spot.castShadow = false;
    this.root.add(this.spot, this.spot.target);
    o.scene.add(this.root, this.marks.mesh, this.smoke.points);
  }

  get active() {
    return this.state === "driving" || this.state === "leaving";
  }
  /** the headlights, for the light they throw in the air (render/volumetric.ts) */
  get beam(): { on: number; position: THREE.Vector3; direction: THREE.Vector3 } | null {
    if (!this.active || this.spot.intensity < 1) return null;
    this.spot.getWorldPosition(this.beamAt.position);
    this.spot.target.getWorldPosition(this.beamAt.direction).sub(this.beamAt.position).normalize();
    this.beamAt.on = this.spot.intensity / 60;
    return this.beamAt;
  }
  private readonly beamAt = { on: 0, position: new THREE.Vector3(), direction: new THREE.Vector3() };
  get loaded() {
    return this.state !== "off" && this.state !== "loading";
  }
  /** the car's middle, for the engine's "is the walker near enough to get in" */
  get position(): THREE.Vector3 {
    return this.root.position;
  }

  /** Load the car and park it (once); the walker's first steps call this, so there is a car to find. */
  preload(): Promise<void> {
    if (!this.loading) {
      this.state = "loading";
      this.loading = this.load().then(() => {
        if (!this.disposed) this.state = "parked";
      });
    }
    return this.loading;
  }

  /** Get in: load if need be, release the brakes and take the camera. */
  async enter(): Promise<void> {
    if (this.active || this.disposed) return;
    await this.preload();
    if (this.disposed || this.active) return;
    const R = this.R!;
    this.body!.setBodyType(R.RigidBodyType.Dynamic, true);
    this.body!.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body!.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.acc = 0;
    this.camYaw = this.heading();
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.camDist = CAM_DIST;
    this.orbitFov = this.o.camera.fov;
    this.state = "driving";
    this.rearGrip = 1;
    this.lastVel.x = this.lastVel.y = this.lastVel.z = 0;
    this.listen(true);
    this.follow(0, true);
    // the key that got us in is a gesture: the browser lets the engine start
    this.audio.start();
  }

  /**
   * Get out: the car brakes to a stop, parks, and resolves with the spot beside
   * the driver's door (or the passenger's, if a wall is at the driver's) and the
   * way the car faces.
   */
  leave(): Promise<{ door: THREE.Vector3; heading: number; fov: number }> {
    return new Promise((resolve) => {
      if (!this.active) {
        resolve({ door: this.door(), heading: this.heading(), fov: this.o.camera.fov });
        return;
      }
      this.state = "leaving";
      this.leaving = resolve;
    });
  }

  private park() {
    this.state = "parked";
    this.speed = 0;
    this.steer = 0;
    this.slip = 0;
    this.slipAngle = 0;
    this.marks.lift(0);
    this.marks.lift(1);
    this.audio.stop();
    this.listen(false);
    this.keys.clear();
    this.dragging = false;
    const R = this.R!;
    this.body!.setLinvel({ x: 0, y: 0, z: 0 }, false);
    this.body!.setAngvel({ x: 0, y: 0, z: 0 }, false);
    this.body!.setBodyType(R.RigidBodyType.Fixed, false);
    // the driver's field of view, for whoever takes the camera next to ease from; the map's comes back
    // with `restoreFov`, once whoever takes the camera is ready to take it
    const fov = this.o.camera.fov;
    const done = this.leaving;
    this.leaving = null;
    done?.({ door: this.door(), heading: this.heading(), fov });
  }

  /** The field of view the camera had before the car took it (`park` leaves the driver's in place). */
  restoreFov() {
    this.o.camera.fov = this.orbitFov;
    this.o.camera.updateProjectionMatrix();
  }

  private async load() {
    const t0 = performance.now();
    const [physics, scene] = await Promise.all([this.o.physics(), this.fetch(this.spec)]);
    if (this.disposed) return;
    this.physics = physics;
    this.R = physics.R;
    this.dress(scene);
    this.build(PARK.x, PARK.z, PARK.heading);
    this.model.visible = true;
    console.info(`[car] ${this.spec.id} ready in ${(performance.now() - t0).toFixed(0)} ms; wheels ${this.wheels.map((w) => `(${w.hub.toArray().map((v) => v.toFixed(2))}) r${w.radius.toFixed(3)}`).join(" ")}`);
  }

  /** The car's model in the engine's frame: metres, facing +z, its wheels' bottoms at FLOOR, mid-car over the origin. */
  private async fetch(spec: CarSpec): Promise<THREE.Object3D> {
    if (spec.model.startsWith("builtin:")) return carScene(spec.model.slice(8) as Shape, spec.paint ?? "#8b9095");
    const ktx2 = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(this.o.renderer);
    const gltf = await new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder).loadAsync(spec.model);
    ktx2.dispose();
    const root = new THREE.Group();
    const inner = gltf.scene;
    if (spec.scale) inner.scale.multiplyScalar(spec.scale);
    if (spec.turn) inner.rotation.y += THREE.MathUtils.degToRad(spec.turn);
    root.add(inner);
    // the model's own names, put into the engine's: its wheels in two groups, its materials by what they are
    if (spec.wheels)
      for (const [axle, names] of [["wheels.front", spec.wheels.front], ["wheels.rear", spec.wheels.rear]] as const) {
        const g = new THREE.Group();
        g.name = axle;
        root.add(g);
        root.updateMatrixWorld(true);
        for (const n of names) {
          const node = inner.getObjectByName(n) ?? inner.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
          if (node) g.attach(node);
        }
      }
    if (spec.materials)
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        if (!m) return;
        if (spec.materials!.paint?.includes(m.name)) m.name = "paint";
        else if (spec.materials!.lamps?.includes(m.name)) m.name = "lights";
        else if (spec.materials!.rubber?.includes(m.name)) m.name = "rubber";
      });
    // stood on its wheels, for a model with another origin
    if (spec.wheels || spec.scale || spec.turn) {
      root.updateMatrixWorld(true);
      const box = new THREE.Box3();
      for (const n of ["wheels.front", "wheels.rear"]) {
        const g = root.getObjectByName(n) ?? root.getObjectByName(n.replace(".", ""));
        if (g) box.expandByObject(g);
      }
      const all = new THREE.Box3().setFromObject(root);
      if (!box.isEmpty()) root.position.set(-(all.min.x + all.max.x) / 2, FLOOR - box.min.y, -(all.min.z + all.max.z) / 2);
    }
    return root;
  }

  /**
   * Another car in this one's place: where it stands, facing as it does, and
   * still being driven if it was. The headlights' lamp and everything else that
   * is in the scene for good stays, so no shader is compiled again.
   */
  async change(spec: CarSpec): Promise<void> {
    if (spec.id === this.spec.id || this.disposed) return;
    await this.preload();
    const scene = await this.fetch(spec);
    if (this.disposed) return;
    const p = this.body!.translation();
    const h = this.heading();
    const wasActive = this.active;
    const world = this.physics!.world;
    this.unlimit?.();
    world.removeVehicleController(this.vehicle!);
    world.removeRigidBody(this.body!);
    disposeTree(this.model);
    this.model.clear();
    this.wheels.length = 0;
    this.lamps.length = 0;
    this.shiny.length = 0;
    this.lampByKey.clear();
    this.env = null;
    this.spec = spec;
    this.dress(scene);
    this.build(p.x, p.z, h);
    if (wasActive) {
      this.body!.setBodyType(this.R!.RigidBodyType.Dynamic, true);
      this.lastVel.x = this.lastVel.y = this.lastVel.z = 0;
      this.rearGrip = 1;
    }
  }

  /**
   * Take the model apart into the body (everything but the wheels, as it is)
   * and four wheels, each in its own pivot at its hub.
   */
  private dress(scene: THREE.Object3D) {
    scene.updateMatrixWorld(true);
    // three's loader drops the dots from node names (PropertyBinding.sanitizeNodeName): `wheels.front` is `wheelsfront`
    const groups = ["wheels.front", "wheels.rear"].map((n) => scene.getObjectByName(n) ?? scene.getObjectByName(n.replace(".", "")));
    // the wheels' meshes, baked into the car's frame and split by side
    type Piece = { geometry: THREE.BufferGeometry; material: THREE.Material; calliper: boolean };
    const sides: Piece[][] = [[], [], [], []]; // FL, FR, RL, RR
    groups.forEach((g, gi) => {
      if (!g) return;
      g.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const geo = floatGeometry(mesh.geometry).applyMatrix4(mesh.matrixWorld);
        const calliper = /_3$/.test(mesh.name);
        const [left, right] = splitByX(geo);
        if (left) sides[gi * 2]!.push({ geometry: left, material: mesh.material as THREE.Material, calliper });
        if (right) sides[gi * 2 + 1]!.push({ geometry: right, material: mesh.material as THREE.Material, calliper });
        geo.dispose();
      });
      g.removeFromParent();
    });

    // Each wheel's hub is the middle of its tyre and rim's bounds: a wheel is symmetric about its hub, so
    // its bounds are centred there however it is turned. And the model's front wheels ARE turned — it was
    // posed with the wheel on lock — so each wheel is first turned back straight about its hub: its tread
    // is longest along the way it rolls, the major axis of its vertices seen from above.
    const box = new THREE.Box3();
    const hubs = sides.map((pieces) => {
      box.makeEmpty();
      for (const p of pieces) if (!p.calliper) box.union((p.geometry.computeBoundingBox(), p.geometry.boundingBox!));
      const centre = box.getCenter(new THREE.Vector3());
      return { centre, hub: centre.clone(), radius: (box.max.y - box.min.y) / 2 };
    });
    // a steered pair's hubs swing about the kingpins, a few centimetres apart along the car: set them level
    for (const [a, b] of [
      [0, 1],
      [2, 3],
    ] as const) {
      const z = (hubs[a]!.hub.z + hubs[b]!.hub.z) / 2;
      hubs[a]!.hub.z = z;
      hubs[b]!.hub.z = z;
    }
    sides.forEach((pieces, i) => {
      const { centre, hub, radius } = hubs[i]!;
      const turned = rollingDirection(pieces.filter((p) => !p.calliper).map((p) => p.geometry));
      const steer = new THREE.Group();
      const spin = new THREE.Group();
      steer.position.copy(hub);
      steer.add(spin);
      for (const p of pieces) {
        p.geometry.translate(-centre.x, -centre.y, -centre.z);
        p.geometry.rotateY(-turned);
        const m = new THREE.Mesh(p.geometry, p.material);
        // the tyre's shadow is the wheel's: rim, disc and calliper sit inside its outline
        m.castShadow = p.material.name === "rubber";
        (p.calliper ? steer : spin).add(m);
      }
      this.model.add(steer);
      this.wheels.push({ steer, spin, hub, radius, front: i < 2 });
    });

    // the body, and its materials made fit for this renderer
    this.model.add(scene);
    const seen = new Map<THREE.Material, THREE.Material>();
    const objs: THREE.Mesh[] = [];
    this.model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) objs.push(o as THREE.Mesh);
    });
    const centre = new THREE.Vector3();
    for (const mesh of objs) {
      // the body casts; the wheels have already said which of their parts do
      if (!this.wheels.some((w) => w.steer === mesh.parent || w.spin === mesh.parent)) mesh.castShadow = true;
      mesh.receiveShadow = true;
      let mat = mesh.material as THREE.MeshStandardMaterial;
      // the lamps: their own material per end, so the head lamps glow white and the tail lamps red
      if (LAMP_MATERIALS.has(mat.name)) {
        mesh.geometry.computeBoundingBox();
        mesh.geometry.boundingBox!.getCenter(centre).applyMatrix4(mesh.matrixWorld);
        const front = centre.z > 0;
        const key = `${mat.name}:${front ? "front" : "rear"}`;
        let lamp = this.lampByKey.get(key);
        if (!lamp) {
          lamp = lampMaterial(mat, front);
          this.lampByKey.set(key, lamp);
          this.lamps.push({ mat: lamp, power: front ? 7 : 4, rear: !front });
          this.shiny.push(lamp);
          this.o.prepare(lamp);
        }
        mesh.material = lamp;
        mesh.castShadow = false;
        continue;
      }
      let done = seen.get(mat);
      if (!done) {
        done = fitMaterial(mat, this.spec.paint);
        seen.set(mat, done);
        if ((done as THREE.MeshStandardMaterial).isMeshStandardMaterial) this.shiny.push(done as THREE.MeshStandardMaterial);
        this.o.prepare(done);
      }
      mat = done as THREE.MeshStandardMaterial;
      mesh.material = mat;
      // glass and the clear coat's film cast no shadow; the car's shape is in its paint
      if (mat.transparent) mesh.castShadow = false;
    }
    // the chassis box, from the body's bounds where the data sheet does not say
    if (this.spec.half) [this.half.x, this.half.y, this.half.z] = this.spec.half;
    else {
      const b = new THREE.Box3().setFromObject(scene);
      const out = Math.max(...this.wheels.map((w) => Math.abs(w.hub.x))) + 0.12;
      this.half = { x: Math.min((b.max.x - b.min.x) / 2, out), y: 0.3, z: (b.max.z - b.min.z) / 2 - 0.04 };
    }
    // Sketchfab's baked contact shadow under the car: the cascades draw a real one
    const plane = scene.getObjectByName("Plane");
    if (plane) plane.visible = false;
    this.merge(scene);
    // the car and its shadow, a few metres round it (longer at a low sun), into the cascades it can be seen in
    const casters: THREE.Object3D[] = [];
    this.model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.castShadow) casters.push(o);
    });
    this.unlimit = this.o.limitShadow?.(this.root, 12, casters) ?? null;
  }
  private unlimit: (() => void) | null = null;

  /**
   * The body's meshes merged into one per material, in the model's frame: the
   * file's 37 body meshes (each its own draw in the view and in every shadow
   * cascade) become a dozen. Nothing in the body moves on its own — only the
   * wheels do, and they are already apart. Parts the file hides (the baked
   * contact shadow) are left out.
   */
  private merge(body: THREE.Object3D) {
    this.model.updateMatrixWorld(true);
    const toModel = this.model.matrixWorld.clone().invert();
    const byMaterial = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean }>();
    body.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      const m = new THREE.Matrix4().multiplyMatrices(toModel, mesh.matrixWorld);
      const geo = floatGeometry(mesh.geometry).applyMatrix4(m);
      if (!geo.index) geo.setIndex(Array.from({ length: geo.getAttribute("position").count }, (_, i) => i));
      // a mirrored node turns its triangles inside out: wind them back, for the one-sided glass
      if (m.determinant() < 0) {
        const idx = geo.index!;
        for (let i = 0; i < idx.count; i += 3) {
          const b = idx.getX(i + 1);
          idx.setX(i + 1, idx.getX(i + 2));
          idx.setX(i + 2, b);
        }
      }
      let entry = byMaterial.get(mesh.material);
      if (!entry) byMaterial.set(mesh.material, (entry = { geos: [], cast: false }));
      entry.geos.push(geo);
      entry.cast ||= mesh.castShadow;
    });
    body.removeFromParent();
    for (const [material, { geos, cast }] of byMaterial) {
      // what one part has and another lacks (a uv on some, not all): zeros, which a material without maps never reads
      const names = new Set(geos.flatMap((g) => Object.keys(g.attributes)));
      for (const g of geos)
        for (const name of names) {
          const size = name === "uv" ? 2 : 3;
          if (!g.getAttribute(name)) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(g.getAttribute("position").count * size), size));
        }
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, material);
      mesh.name = `car:${material.name}`;
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      this.model.add(mesh);
    }
  }
  private readonly lampByKey = new Map<string, THREE.MeshStandardMaterial>();
  private yawInertia = 3000;

  /** The chassis and its vehicle controller, parked. */
  private build(x: number, z: number, heading: number) {
    const R = this.R!;
    const world = this.physics!.world;
    const bodyDesc = R.RigidBodyDesc.fixed()
      .setTranslation(x, this.restHeight(x, z), z)
      .setRotation(yawQuat(heading))
      .setCcdEnabled(true)
      .setLinearDamping(0.02)
      .setAngularDamping(0.4)
      .setCanSleep(false);
    this.body = world.createRigidBody(bodyDesc);
    // a box's inertia, for a car's mass: I = m/12 (a² + b²) about each axis
    const { half: HALF, spec: { mass: MASS } } = this;
    const w = HALF.x * 2;
    const h = 1.1;
    const l = HALF.z * 2;
    const inertia = { x: (MASS / 12) * (h * h + l * l), y: (MASS / 12) * (w * w + l * l), z: (MASS / 12) * (w * w + h * h) };
    this.yawInertia = inertia.y;
    this.frontArm = (this.wheels[0]?.hub.z ?? 1.27) - COM.z;
    this.rearArm = (this.wheels[2]?.hub.z ?? -1.17) - COM.z;
    this.chassis = world.createCollider(
      R.ColliderDesc.cuboid(HALF.x, HALF.y, HALF.z)
        .setTranslation(0, HALF_Y_AT, 0)
        .setMassProperties(MASS, COM, inertia, { x: 0, y: 0, z: 0, w: 1 })
        // it scrapes along a wall rather than sticking to it
        .setFriction(0.25)
        .setRestitution(0.15),
      this.body,
    );

    const v = world.createVehicleController(this.body);
    v.indexUpAxis = 1;
    v.setIndexForwardAxis = 2;
    for (const wh of this.wheels) {
      // hung SUSP_REST - SAG above the hub, so under the car's weight the wheel sits where the model has it
      v.addWheel({ x: wh.hub.x, y: wh.hub.y + SUSP_REST - SAG, z: wh.hub.z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, SUSP_REST, wh.radius);
      const i = v.numWheels() - 1;
      v.setWheelMaxSuspensionTravel(i, SUSP_TRAVEL);
      v.setWheelSuspensionStiffness(i, SUSP_STIFFNESS);
      v.setWheelSuspensionCompression(i, SUSP_COMPRESSION);
      v.setWheelSuspensionRelaxation(i, SUSP_RELAXATION);
      v.setWheelMaxSuspensionForce(i, SUSP_MAX_FORCE);
      v.setWheelFrictionSlip(i, this.spec.grip);
      v.setWheelSideFrictionStiffness(i, SIDE_STIFFNESS);
    }
    this.vehicle = v;
    this.train = new Drivetrain(this.spec, this.wheels[2]?.radius ?? 0.33);
    this.camBall = new R.Ball(CAM_RADIUS);
    this.safe.x = x;
    this.safe.z = z;
    this.safe.heading = heading;
    this.safe.y = this.restHeight(x, z);
    this.sync();
  }

  /** the chassis origin's height when the car stands on the ground at (x, z) (city/terrain.ts) */
  private restHeight(x = PARK.x, z = PARK.z) {
    const rear = this.wheels[2];
    return terrain()!.at(x, z) + (rear ? rear.radius - rear.hub.y : 0.63);
  }

  private heading(): number {
    if (!this.body) return PARK.heading;
    const r = this.body.rotation();
    this.q.set(r.x, r.y, r.z, r.w);
    this.fwd.set(0, 0, 1).applyQuaternion(this.q);
    return Math.atan2(this.fwd.x, this.fwd.z);
  }

  /** beside the driver's door (left-hand drive: the +x side), or the other door if a wall is there */
  private door(): THREE.Vector3 {
    const p = this.root.position;
    const h = this.heading();
    // the car's left, +x in its own frame
    const lx = Math.cos(h);
    const lz = -Math.sin(h);
    const world = this.physics!.world;
    const R = this.R!;
    let side = 1;
    const ray = new R.Ray({ x: p.x, y: groundAt(p.x, p.z) + 0.9, z: p.z }, { x: lx, y: 0, z: lz });
    const hit = world.castRay(ray, 2.2, true, undefined, undefined, this.chassis!, this.body!);
    if (hit) side = -1;
    const dx = p.x + lx * 1.6 * side - Math.sin(h) * 0.3;
    const dz = p.z + lz * 1.6 * side - Math.cos(h) * 0.3;
    return new THREE.Vector3(dx, groundAt(dx, dz) + 0.05, dz);
  }

  // ---- per frame -----------------------------------------------------------

  update(dtMs: number) {
    if (!this.loaded) return;
    const dt = Math.min(dtMs / 1000, 0.1);
    if (this.active) {
      this.acc += dt;
      let n = 0;
      this.jolt = 0;
      const t0 = performance.now();
      while (this.acc >= STEP && n < MAX_STEPS) {
        this.remember();
        this.step(STEP);
        this.o.stepped?.();
        this.acc -= STEP;
        n++;
      }
      if (n === MAX_STEPS) this.acc = 0;
      this.lastJolt = this.jolt;
      this.physicsMs += (performance.now() - t0 - this.physicsMs) * 0.05;
    }
    // drawn between the last two physics steps, as far on as the time left over says
    this.sync(this.active ? this.acc / STEP : 1);
    this.animate(dt);
    this.lights();
    this.tyres(dt);
    if (this.active) {
      this.follow(dt, false);
      let grounded = false;
      for (let i = 0; i < 4; i++) if (this.vehicle!.wheelIsInContact(i)) grounded = true;
      this.audio.update(dt, { speed: this.speed, throttle: this.throttle, slip: this.slip, grounded, rpm: this.train.rpm, gear: this.train.gear, redline: this.spec.redline });
      if (this.impact > 0) {
        this.audio.thud(this.impact);
        this.impact = 0;
      }
    }
  }

  /** Smoke and rubber from each sliding rear wheel. */
  private tyres(dt: number) {
    const v = this.vehicle;
    if (!v) return;
    const r = this.root.quaternion;
    this.right3.set(-1, 0, 0).applyQuaternion(r);
    const lv = this.body!.linvel();
    for (let k = 0; k < 2; k++) {
      const i = 2 + k;
      if (!this.active || this.slip < 0.12 || !v.wheelIsInContact(i) || !v.wheelContactPoint(i, this.contact)) {
        this.marks.lift(k);
        continue;
      }
      const c = this.contact;
      // rubber marks stone, not turf: on a lawn or a bed the tyre only slides (city/soft-ground.ts)
      if (this.o.soft?.(c.x, c.z)) {
        this.marks.lift(k);
        continue;
      }
      // on the drawn surface: the streets lie a few centimetres over the collider
      this.marks.lay(k, c.x, c.y + VISUAL_LIFT + 0.01, c.z, this.right3.x, this.right3.z, 0.2 + this.slip * 0.45);
      if (this.slip > 0.25) this.smoke.emit(k, dt, (this.slip - 0.25) / 0.75, c.x, c.y + VISUAL_LIFT, c.z, lv.x, lv.z);
    }
    this.marks.update(dt);
    this.o.renderer.getSize(this.viewport);
    this.smoke.update(dt, this.o.camera, this.viewport.y, worldUniforms.uNight.value);
  }

  private step(h: number) {
    const body = this.body!;
    const v = this.vehicle!;
    const k = this.keys;
    const lv = body.linvel();
    const r = body.rotation();
    this.q.set(r.x, r.y, r.z, r.w);
    this.fwd.set(0, 0, 1).applyQuaternion(this.q);
    const along = lv.x * this.fwd.x + lv.y * this.fwd.y + lv.z * this.fwd.z;
    this.speed = along;

    // a collision: speed lost faster than any brake could take it
    // (the body itself touching something: a tyre scrubbing hard can jolt the velocity as much)
    const drop = Math.hypot(this.lastVel.x, this.lastVel.z) - Math.hypot(lv.x, lv.z);
    if (drop > IMPACT && this.touching()) {
      this.impact = Math.max(this.impact, drop);
      this.impacts++;
      this.shake = Math.max(this.shake, Math.min(drop / SHAKE_FULL, 1));
      // The solver stops the car dead against a wall; give some of it back. `wall` points from what
      // was hit towards the car: what the car had coming in along it, it now has going out, by BOUNCE.
      const w = this.wall;
      const into = -(this.lastVel.x * w.x + this.lastVel.z * w.z);
      const now = lv.x * w.x + lv.z * w.z;
      const out = Math.min(into * BOUNCE, BOUNCE_MAX);
      if (into > 0 && now < out) {
        lv.x += w.x * (out - now);
        lv.z += w.z * (out - now);
        body.setLinvel(lv, true);
      }
    }
    this.jolt = Math.max(this.jolt, Math.hypot(lv.x - this.lastVel.x, lv.z - this.lastVel.z));
    this.lastVel.x = lv.x;
    this.lastVel.y = lv.y;
    this.lastVel.z = lv.z;

    const leaving = this.state === "leaving";
    const gas = !leaving && (k.has("KeyW") || k.has("ArrowUp"));
    const back = !leaving && (k.has("KeyS") || k.has("ArrowDown"));
    const hand = leaving || k.has("Space");
    const left = !leaving && (k.has("KeyA") || k.has("ArrowLeft"));
    const right = !leaving && (k.has("KeyD") || k.has("ArrowRight"));

    // what is under each wheel, and how well a tyre holds it in this weather
    const snow = worldUniforms.uSnow.value;
    const wet = worldUniforms.uWet.value;
    let roll = 0;
    let sum = 0;
    for (let i = 0; i < 4; i++) {
      const at = v.wheelIsInContact(i) ? v.wheelContactPoint(i, this.contact) : null;
      const under = at ? terrain()!.underWheel(at.x, at.z) : ASPHALT;
      this.mu[i] = gripOn(under, wet, snow) * this.spec.grip;
      sum += this.mu[i]!;
      roll += rollOn(under, snow) / 4;
    }
    this.grip = sum / 4;
    const weight = this.spec.mass * 9.81;
    const hold = this.grip * weight;

    let engine = 0;
    let brake = 0;
    let stop = false;
    if (gas && !back) {
      if (along < -0.5) stop = true;
    } else if (back && !gas) {
      if (along > 0.5) stop = true;
      else engine = -Math.min(REVERSE, hold * 0.6) * Math.max(0, 1 - (Math.max(-along, 0) / REVERSE_TOP) ** 2);
    } else if (gas && back) stop = true;
    if (leaving) stop = true;
    this.braking = stop && Math.abs(along) > 0.2;
    // the pedal, shared by the wheels, and never past what the road takes: the anti-lock's work, which leaves the front tyres some grip to steer with
    if (stop) brake = Math.min(BRAKE, (hold / 4) * 0.88);
    const drive = this.train.step(h, along, gas && !back && !stop ? 1 : 0);
    if (gas && !back && !stop) engine = drive;
    // rolling along with neither pedal down: the engine and the tyres hold it back; at a crawl, enough to stand still on the hill
    else if (!stop && engine === 0) brake = Math.abs(along) < 0.6 ? 700 : (-drive + roll * weight) / 4;
    // more than the driven wheels can put down spins them; the car's traction control takes the rest away
    const share = this.spec.drive === "awd" ? 1 : 0.55;
    const spin = Math.abs(engine) / Math.max(hold * share, 1);
    if (spin > 0.92 && !hand) engine *= 0.92 / spin;

    const steerIn = (left ? 1 : 0) - (right ? 1 : 0);

    // The slip angles: the car's sideways speed (towards its left, +x) against its forward speed — at
    // the middle (the drift angle everyone sees), and at each axle, where the turning adds its own
    // sideways speed. A car turning tightly on its tyres has a large angle at its middle and none at its
    // rear axle; a car drifting has one at the rear. So it is the rear axle's that says "sliding".
    this.right3.set(1, 0, 0).applyQuaternion(this.q);
    const lat = lv.x * this.right3.x + lv.y * this.right3.y + lv.z * this.right3.z;
    const ground = Math.hypot(along, lat);
    const yaw = body.angvel().y;
    const fwdSpeed = Math.max(Math.abs(along), 0.5);
    this.slipAngle = ground > 3 ? Math.atan2(lat, fwdSpeed) : 0;
    this.rearSlip = ground > 3 ? Math.atan2(lat + yaw * this.rearArm, fwdSpeed) : 0;
    const frontSlip = ground > 3 ? Math.atan2(lat + yaw * this.frontArm, fwdSpeed) : 0;
    const beta = Math.abs(this.slipAngle);
    const rear = Math.abs(this.rearSlip);
    // in a drift from DRIFT_BETA until the slide has all but gone (or the throttle has lifted): hysteresis,
    // so a countersteer that narrows the angle does not drop straight out of it
    if (rear > DRIFT_BETA && along > 3) this.inDrift = true;
    else if (rear < DRIFT_BETA * 0.4 || along < 3) this.inDrift = false;

    // sliding, the lock stays wide: countersteer needs the wheel
    const sliding = THREE.MathUtils.clamp((rear - 0.08) / 0.15, 0, 1);
    // full lock at a crawl; at speed, the angle of the tightest circle the tyres can hold (v² / r = μ g) and a
    // little over it: a held key takes the bend at the limit, and past it the front washes wide
    const wheelbase = this.frontArm - this.rearArm;
    const limit = Math.atan((wheelbase * this.grip * 9.81 * STEER_OVER) / Math.max(along * along, 1));
    const lock = Math.min(STEER_LOCK, limit * (1 + 2 * sliding));
    // and the front wheels find the slide themselves: sliding, they point along the way the front of the
    // car is going (the countersteer a driver's hands would give), the keys steering about that; so the
    // fronts never fight the drift, and the assist below decides its angle
    const auto = along > 3 ? sliding * THREE.MathUtils.clamp(frontSlip, -0.6, 0.6) : 0;
    const want = auto + steerIn * lock * (1 - sliding);
    this.steer += (want - this.steer) * (1 - Math.exp(-STEER_RATE * h));
    this.throttle = gas && !stop ? 1 : 0;

    // the handbrake is pulled over a few hundredths of a second, not in one step: the lever's travel
    this.hand += ((hand ? 1 : 0) - this.hand) * (1 - Math.exp(-(hand ? HAND_PULL : HAND_RELEASE) * h));
    const pull = leaving ? 1 : this.hand;

    // the rear tyres' grip: dropped by the handbrake, held low on the gas while sliding, loosened by power
    let grip = 1;
    if (hand && !leaving && along > 5) grip = DRIFT_GRIP_HAND;
    else if (this.inDrift && gas) grip = DRIFT_GRIP_HOLD;
    else if (gas && steerIn !== 0 && along > POWER_SPEED) grip = DRIFT_GRIP_POWER;
    this.rearGrip += (grip - this.rearGrip) * (1 - Math.exp(-(grip < this.rearGrip ? GRIP_LOSE : GRIP_RECOVER) * h));

    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const driven = this.spec.drive === "awd" || engine < 0 ? 1 / 4 : (this.spec.drive === "fwd") === front ? 1 / 2 : 0;
      v.setWheelEngineForce(i, ENGINE_SIGN * engine * driven * (front ? 1 : 1 - (pull > 0.01 ? pull : 0)));
      // the brake is an impulse cap per step: a force times the step
      // (at speed the handbrake only needs to break the rear tyres loose, not stop the car: DRIFT_HANDBRAKE)
      const b = !front && pull > 0.01 ? Math.max(brake, (along > 5 && !leaving ? DRIFT_HANDBRAKE : HANDBRAKE) * pull) : brake;
      v.setWheelBrake(i, b * h);
      v.setWheelSteering(i, front ? STEER_SIGN * this.steer : 0);
      if (!front) {
        // less grip sideways, and a lower ceiling on all the grip the tyre has: past it, it slides
        v.setWheelSideFrictionStiffness(i, SIDE_STIFFNESS * this.rearGrip);
        v.setWheelFrictionSlip(i, this.mu[i]! * (0.4 + 0.6 * this.rearGrip));
      } else v.setWheelFrictionSlip(i, this.mu[i]!);
    }

    // the way the car is going, and how fast that turns: the arc the drift is on
    const travel = Math.atan2(lv.x, lv.z);
    let turn = travel - this.lastTravel;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn)) / h;
    this.lastTravel = travel;
    this.pathRate += ((ground > 3 ? turn : 0) - this.pathRate) * (1 - Math.exp(-12 * h));

    // The drift assist. Sliding, the car's rate of turn is steered so that the slip angle settles on a
    // target the keys choose: steering into the slide (the way the tail went) widens it, against it
    // (countersteer) narrows it, neither holds it — all while the throttle is down. Off the throttle
    // the target is straight, and the car comes back in line as the rear grip returns. Past the guard
    // the nose is pulled round towards the travel whatever the keys say: it takes effort to spin.
    if (ground > 4 && !leaving) {
      const w = body.angvel();
      const iy = this.yawInertia;
      let accel = 0;
      const drift = this.inDrift ? 1 : THREE.MathUtils.clamp((rear - 0.06) / 0.1, 0, 1);
      if (drift > 0) {
        const side = Math.sign(this.slipAngle);
        // +1 steering into the slide (turning further), -1 countersteering
        const into = -steerIn * side;
        const aim = gas && along > 3 ? side * (DRIFT_ANGLE + DRIFT_ANGLE_STEER * into) : 0;
        // dβ/dt ≈ path rate - yaw rate: to move β towards the aim, turn at the path's rate less the error
        const wantYaw = this.pathRate - DRIFT_HOLD * (aim - this.slipAngle);
        accel += drift * (gas ? YAW_ASSIST : YAW_ASSIST * 0.6) * (wantYaw - w.y);
      }
      if (beta > SPIN_GUARD) accel += Math.sign(this.slipAngle) * (beta - SPIN_GUARD) * SPIN_STIFFNESS;
      // the handbrake's flick: the nose swings the way you steer, the tail out the other way
      if (hand && along > 5 && beta < 0.5) accel += steerIn * HAND_KICK * pull;
      if (accel !== 0) body.applyTorqueImpulse({ x: 0, y: iy * accel * h, z: 0 }, true);
    }

    // how hard the rear tyres slide: the slip angle, a locked rear at speed, a hard stop
    const locked = hand && ground > 3 ? Math.min(ground / 12, 1) * 0.85 : 0;
    const braking = stop && Math.abs(along) > 8 ? 0.3 : 0;
    const wheelspin = this.throttle && spin > 1.05 ? Math.min((spin - 1.05) * 0.8, 0.45) : 0;
    this.slip = Math.max(THREE.MathUtils.clamp((rear - 0.1) / 0.35, 0, 1) * Math.min(ground / 8, 1), locked, braking, wheelspin);

    // air drag against the motion
    const sp = Math.hypot(lv.x, lv.y, lv.z);
    body.resetForces(false);
    this.force.x = -lv.x * sp * DRAG;
    this.force.y = -lv.y * sp * DRAG;
    this.force.z = -lv.z * sp * DRAG;
    // a drift on the gas carries its speed: the tyres' scrub is paid back along the way the car is going
    // (the handbrake's slide too, from the moment the tail steps out: the entry keeps its speed)
    if ((this.inDrift || (hand && rear > DRIFT_BETA)) && gas && sp > 3) {
      const k = (DRIFT_PUSH * (this.spec.mass / 1500) * Math.min(this.grip, 1)) / sp;
      this.force.x += lv.x * k;
      this.force.z += lv.z * k;
    }
    body.addForce(this.force, true);

    v.updateVehicle(h);
    const world = this.physics!.world;
    world.timestep = h;
    world.step();

    // the last place it stood square on the ground: where the harbour gives it back
    const p = body.translation();
    this.sinceSafe += h;
    if (this.sinceSafe > 0.5 && p.y > groundAt(p.x, p.z) - 0.3 && this.fwd.y < 0.3 && this.fwd.y > -0.3) {
      let n = 0;
      for (let i = 0; i < 4; i++) if (v.wheelIsInContact(i)) n++;
      if (n === 4) {
        this.safe.x = p.x;
        this.safe.z = p.z;
        this.safe.y = p.y;
        this.safe.heading = this.heading();
        this.sinceSafe = 0;
      }
    }
    // in the harbour — or under the street, where a wall it was set down inside pushed it (the capture
    // scripts' teleports can do that): back to the last road it stood on
    if (p.y < Math.max(WATER_Y, groundAt(p.x, p.z) - 1.2)) {
      this.splashes++;
      this.place(this.safe.x - Math.sin(this.safe.heading) * 3, this.safe.z - Math.cos(this.safe.heading) * 3, this.safe.heading, this.safe.y + 0.3);
      return;
    }

    if (leaving && Math.abs(along) < 0.6) this.park();
  }

  /**
   * Is the chassis (not its wheels) in contact with anything? If it is, `wall`
   * is the deepest contact's normal, level, pointing from it towards the car.
   */
  private touching(): boolean {
    const world = this.physics!.world;
    const me = this.chassis!;
    let hit = false;
    let deepest = Infinity;
    world.contactPairsWith(me, (other) => {
      world.contactPair(me, other, (m, flipped) => {
        for (let i = 0; i < m.numContacts(); i++) {
          hit = true;
          const d = m.contactDist(i);
          if (d >= deepest) continue;
          deepest = d;
          // the manifold's normal runs from the pair's first collider to its second: from the car, unless flipped
          const n = m.normal();
          const s = flipped ? 1 : -1;
          const len = Math.hypot(n.x, n.z);
          if (len > 1e-3) this.wall.set((n.x / len) * s, 0, (n.z / len) * s);
        }
      });
    });
    return hit;
  }
  private readonly wall = new THREE.Vector3();

  /** Set the chassis down at (x, z) facing `heading`, at rest. */
  private place(x: number, z: number, heading: number, y = this.restHeight(x, z) + 0.2) {
    const body = this.body!;
    body.setTranslation({ x, y, z }, true);
    body.setRotation(yawQuat(heading), true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.snapped = true;
    this.steer = 0;
    this.camYaw = heading;
    this.lastVel.x = this.lastVel.y = this.lastVel.z = 0;
    this.rearGrip = 1;
    this.inDrift = false;
    this.hand = 0;
    this.train.reset();
  }

  /** R: back on its wheels where it is, facing the way it was going */
  private reset() {
    const p = this.body!.translation();
    this.resets++;
    this.place(p.x, p.z, this.heading(), Math.max(p.y, this.restHeight(p.x, p.z)) + 0.5);
  }

  /**
   * The model onto the chassis, `alpha` of the way from where the step before
   * the last left it to where the last one did. Physics runs at 120 Hz and the
   * screen at whatever it runs at: at 60 Hz that is two steps a frame, evenly,
   * but at 120 or 144 Hz (or any frame that runs a little long) it is one, none
   * or two, and a car drawn at its latest step moved on screen in uneven jumps —
   * a judder the chase camera, following it, carried into the whole view.
   * Drawn in between, it moves as smoothly as the frames come, a step (8 ms) behind.
   */
  private sync(alpha = 1) {
    const b = this.body;
    if (!b) return;
    const p = b.translation();
    const r = b.rotation();
    this.root.position.set(p.x, p.y, p.z);
    this.root.quaternion.set(r.x, r.y, r.z, r.w);
    if (alpha < 1 && !this.snapped) {
      this.root.position.lerpVectors(this.prevP, this.root.position, alpha);
      this.root.quaternion.slerpQuaternions(this.prevQ, this.q.copy(this.root.quaternion), alpha);
    }
    this.snapped = false;
  }
  /** the chassis' pose before the latest step, and whether it was set down since (a teleport is not lerped across) */
  private remember() {
    const b = this.body!;
    const p = b.translation();
    const r = b.rotation();
    this.prevP.set(p.x, p.y, p.z);
    this.prevQ.set(r.x, r.y, r.z, r.w);
  }
  private readonly prevP = new THREE.Vector3();
  private readonly prevQ = new THREE.Quaternion();
  private snapped = true;

  private animate(dt: number) {
    const v = this.vehicle;
    if (!v) return;
    const hand = this.keys.has("Space") || this.state === "leaving";
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i]!;
      // the hub rides its spring: the connection point less the suspension's length
      const len = this.active ? (v.wheelSuspensionLength(i) ?? SUSP_REST - SAG) : SUSP_REST - SAG;
      w.steer.position.y = w.hub.y + SUSP_REST - SAG - len;
      if (w.front) w.steer.rotation.y = this.steer;
      // roll with the road; a locked rear wheel slides without turning
      const locked = hand && !w.front;
      if (!locked && this.active) w.spin.rotation.x = (w.spin.rotation.x + (this.speed / w.radius) * dt) % (Math.PI * 2);
    }
  }

  private lights() {
    const night = worldUniforms.uNight.value;
    // driven, the lamps are lit — faintly by day (running lights), fully at night; parked, they are off
    const on = this.active ? 0.12 + 0.88 * night : 0;
    // the brake lamps, at any hour: the brightest thing on the back of a car
    for (const l of this.lamps) l.mat.emissiveIntensity = l.power * on + (l.rear && this.active && this.braking ? 6 : 0);
    this.spot.intensity = this.active ? 60 * night : 0;
    // the sky's reflection map, held by the car's own materials: the scene's is dimmed for stone and
    // plaster, and a metallic paint lit by that alone reads as a black hole in the street
    const env = this.o.scene.environment;
    if (env !== this.env) {
      this.env = env;
      for (const m of this.shiny) {
        m.envMap = env;
        m.needsUpdate = true;
      }
    }
    const k = ENV_INTENSITY * (1 - 0.6 * night);
    for (const m of this.shiny) m.envMapIntensity = k;
  }
  private env: THREE.Texture | null = null;
  /** every car material, lamps included, for the reflection map */
  private readonly shiny: THREE.MeshStandardMaterial[] = [];

  /**
   * The chase camera: behind and above, looking a little ahead of the car,
   * further back and wider the faster it goes; swung round by a drag, swinging
   * back when let go; pulled in short of any wall between it and the car.
   */
  private follow(dt: number, snap: boolean) {
    const cam = this.o.camera;
    // the drawn car's heading (see `sync`), so the camera turns with what is on screen, step for step
    this.fwd.set(0, 0, 1).applyQuaternion(this.root.quaternion);
    const heading = Math.atan2(this.fwd.x, this.fwd.z);
    const speed = Math.abs(this.speed);
    const fast = THREE.MathUtils.clamp(speed / FAST, 0, 1);
    // follow the direction of travel: when reversing, the camera stays behind the nose's back; in a
    // drift it swings part way from the nose towards where the car is going, so the road ahead stays in view
    const swing = this.speed > 3 ? this.slipAngle * DRIFT_CAMERA : 0;
    let d = heading + swing - this.camYaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.camYaw = snap ? heading : this.camYaw + d * (1 - Math.exp(-(2.5 + speed * 0.15) * dt));
    this.sinceLook += dt;
    if (!this.dragging && this.sinceLook > 1.2) {
      const back = 1 - Math.exp(-2.5 * dt);
      this.lookYaw -= Math.atan2(Math.sin(this.lookYaw), Math.cos(this.lookYaw)) * back;
      this.lookPitch -= this.lookPitch * back;
    }
    const yaw = this.camYaw + this.lookYaw;
    const pitch = THREE.MathUtils.clamp(CAM_PITCH + this.lookPitch, -0.1, 1.2);

    const p = this.root.position;
    // look a little ahead of the car, more at speed
    const ahead = Math.min(speed * 0.12, 3);
    this.target.set(p.x + Math.sin(heading) * ahead, p.y + CAM_HEIGHT, p.z + Math.cos(heading) * ahead);
    const cp = Math.cos(pitch);
    this.dir.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    const want = (CAM_DIST + (CAM_DIST_FAST - CAM_DIST) * fast) * this.zoom;

    let reach = want;
    this.castFrom.x = this.target.x;
    this.castFrom.y = this.target.y;
    this.castFrom.z = this.target.z;
    this.castDir.x = this.dir.x;
    this.castDir.y = this.dir.y;
    this.castDir.z = this.dir.z;
    const hit = this.physics!.world.castShape(this.castFrom, Car.NO_ROT, this.castDir, this.camBall!, 0, want, false, undefined, CAMERA_CAST, this.chassis!, this.body!);
    if (hit) reach = Math.max(1.2, hit.time_of_impact - 0.05);
    this.camDist = snap || reach < this.camDist ? reach : this.camDist + (reach - this.camDist) * (1 - Math.exp(-3 * dt));
    cam.position.copy(this.target).addScaledVector(this.dir, this.camDist);
    cam.lookAt(this.target);
    // a knock shakes the camera, as hard as the car was stopped, and dies away in half a second or so:
    // a few incommensurate sines, so it never repeats, and a little roll
    if (this.shake > 0.002) {
      this.shakeT += dt;
      const t = this.shakeT;
      const a = this.shake * this.shake * SHAKE_AMPLITUDE;
      cam.position.x += a * (Math.sin(t * 71) + 0.5 * Math.sin(t * 131 + 1.3));
      cam.position.y += a * (Math.sin(t * 83 + 0.7) + 0.5 * Math.sin(t * 149 + 2.1));
      cam.position.z += a * (Math.sin(t * 67 + 2.9) + 0.5 * Math.sin(t * 113 + 0.4));
      cam.rotateZ(a * 0.12 * Math.sin(t * 59 + 1.7));
      this.shake *= Math.exp(-5 * dt);
    } else this.shake = 0;
    const fov = FOV + (FOV_FAST - FOV) * fast * fast;
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov = snap ? fov : cam.fov + (fov - cam.fov) * (1 - Math.exp(-3 * dt));
      cam.updateProjectionMatrix();
    }
  }

  // ---- input -------------------------------------------------------------

  private listen(on: boolean) {
    const f = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
    f("keydown", this.onKeyDown);
    f("keyup", this.onKeyUp);
    f("blur", this.onBlur);
    f("pointermove", this.onPointerMove);
    f("pointerup", this.onPointerUp);
    if (on) {
      this.o.canvas.addEventListener("pointerdown", this.onPointerDown);
      this.o.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    } else {
      this.o.canvas.removeEventListener("pointerdown", this.onPointerDown);
      this.o.canvas.removeEventListener("wheel", this.onWheel);
    }
  }

  private static readonly HANDLED = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "KeyR", "KeyM"]);

  private readonly onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (!Car.HANDLED.has(e.code)) return;
    e.preventDefault();
    if (e.code === "KeyM") {
      if (!e.repeat) this.audio.toggleMute();
      return;
    }
    if (e.code === "KeyR") {
      if (!e.repeat && this.state === "driving") this.reset();
      return;
    }
    this.keys.add(e.code);
  };
  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };
  private readonly onBlur = () => this.keys.clear();
  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
  };
  private readonly onPointerUp = () => (this.dragging = false);
  /** the wheel (and a trackpad's pinch, which arrives as a wheel with ctrl held) zooms the chase camera */
  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0015)), ZOOM_MIN, ZOOM_MAX);
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.sinceLook = 0;
    this.lookYaw -= e.movementX * LOOK_SPEED;
    this.lookPitch = THREE.MathUtils.clamp(this.lookPitch + e.movementY * LOOK_SPEED, -0.3, 1.0);
  };

  /** For the capture scripts: hold keys down (or let them go) as if typed. */
  press(code: string, down: boolean) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  /** For the capture scripts: the height of the first solid straight down through (x, z) from `from`, or null. */
  groundAt(x: number, z: number, from = 60): number | null {
    if (!this.physics || !this.R) return null;
    const hit = this.physics.world.castRay(new this.R.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 }), 200, true, undefined, undefined, this.chassis ?? undefined, this.body ?? undefined);
    return hit ? from - hit.timeOfImpact : null;
  }

  /** For the capture scripts: set the car down somewhere else, facing `heading`. */
  teleport(x: number, z: number, heading = this.heading()) {
    if (this.body) this.place(x, z, heading);
    this.sync();
  }

  private tyreGap(): number[] {
    const v = this.vehicle;
    if (!v) return [];
    return this.wheels.map((w, i) => {
      if (!v.wheelIsInContact(i) || !v.wheelContactPoint(i, this.contact)) return NaN;
      return w.steer.getWorldPosition(this.v3).y - w.radius - this.contact.y;
    });
  }

  /** For the capture scripts (`window.__engine.car`). */
  get info(): CarInfo {
    const v = this.vehicle;
    let contact = 0;
    const suspension: number[] = [];
    if (v)
      for (let i = 0; i < v.numWheels(); i++) {
        if (v.wheelIsInContact(i)) contact++;
        suspension.push(v.wheelSuspensionLength(i) ?? 0);
      }
    const p = this.root.position;
    return {
      state: this.state,
      id: this.spec.id,
      gear: this.speed < -0.5 ? 0 : (this.train?.gear ?? 0) + 1,
      rpm: this.train?.rpm ?? 0,
      grip: this.grip,
      position: [p.x, p.y, p.z],
      heading: this.heading(),
      speed: this.speed,
      kmh: this.speed * 3.6,
      steer: this.steer,
      wheelsInContact: contact,
      suspension,
      resets: this.resets,
      splashes: this.splashes,
      fov: this.o.camera.fov,
      physicsMs: this.physicsMs,
      slipAngle: THREE.MathUtils.radToDeg(this.slipAngle),
      rearSlipAngle: THREE.MathUtils.radToDeg(this.rearSlip),
      drifting: this.active && this.inDrift,
      rearGrip: this.rearGrip,
      slip: this.slip,
      skidMarks: this.marks.count,
      impacts: this.impacts,
      jolt: this.lastJolt,
      tyreGap: this.tyreGap(),
      shake: this.shake,
      smokePuffs: this.smoke.count,
      audio: this.audio.state,
    };
  }

  dispose() {
    this.disposed = true;
    this.unlimit?.();
    this.listen(false);
    disposeTree(this.root);
    this.root.removeFromParent();
    this.marks.dispose();
    this.smoke.dispose();
    this.audio.dispose();
    // the world is the engine's; the vehicle controller is ours
    if (this.vehicle && this.physics) this.physics.world.removeVehicleController(this.vehicle);
  }
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const m = mesh.material as THREE.MeshStandardMaterial;
    for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) t?.dispose();
    m.dispose();
  });
}

/**
 * The materials that are lamps, by the model's names: the head lamps' lenses
 * and reflectors (`lights`, `glass`), and the textured lamp clusters
 * (`tex_shiny`, whose emissive map already holds the tail lamps' red and the
 * indicators' amber).
 */
const LAMP_MATERIALS = new Set(["lights", "glass", "tex_shiny"]);

/**
 * A lamp, one end's copy of the model's material (its transmission swapped for
 * plain transparency — the transmission pass would render the whole city a
 * second time for two headlamps), with an emissive that `lights()` turns up at
 * night: warm white at the front, red at the back unless the lamp's own
 * emissive map says what colour it is.
 */
function lampMaterial(src: THREE.MeshStandardMaterial, front: boolean): THREE.MeshStandardMaterial {
  const m = src.clone() as THREE.MeshPhysicalMaterial;
  m.name = `${src.name}-${front ? "head" : "tail"}`;
  if (m.isMeshPhysicalMaterial) m.transmission = 0;
  m.transparent = true;
  m.opacity = Math.max(src.opacity, 0.45);
  m.depthWrite = false;
  // one pass, not three's two for a double-sided transparent (back faces, then front): the lamps are shells
  m.forceSinglePass = true;
  // a textured cluster glows in its own colours (the tail lamps' red is in its colour map); a plain lens in the lamp's
  if (src.map) {
    m.emissiveMap = src.map;
    m.emissive = new THREE.Color("#ffffff");
    // The tail cluster's texture carries the lettering between the lamps (PORSCHE, 911 Carrera 4S) in
    // white on the same map: glowing "in its own colours", the badge lit up with the lamps. Only the
    // coloured texels glow — the red of the tail lamps, the amber of the indicators; grey and white,
    // which have no chroma, stay unlit.
    if (!front) {
      m.customProgramCacheKey = () => "car-tail-lamp";
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <emissivemap_fragment>",
          /* glsl */ `#include <emissivemap_fragment>
          #ifdef USE_EMISSIVEMAP
            float chroma = max(emissiveColor.r, max(emissiveColor.g, emissiveColor.b)) - min(emissiveColor.r, min(emissiveColor.g, emissiveColor.b));
            totalEmissiveRadiance *= smoothstep(0.12, 0.35, chroma);
          #endif`,
        );
      };
    }
  } else m.emissive = new THREE.Color(front ? "#fff1dc" : "#ff1a0a");
  m.emissiveIntensity = 0;
  return m;
}

/** A model material as this renderer wants it: no transmission pass, glass that does not write depth. */
function fitMaterial(src: THREE.Material, paint?: string): THREE.Material {
  const phys = src as THREE.MeshPhysicalMaterial;
  const std = src as THREE.MeshStandardMaterial;
  // The paint, in the garage's colour. The Porsche's is a near-black under a dark, half-clear film (`coat`), which in a city lit by a
  // sky with no ground in its reflection map reads as a hole in the street, and at night as nothing at all:
  // GT silver instead, under a thinner, clear film for the gloss.
  if (src.name === "paint") {
    if (paint) std.color.set(paint);
    std.metalness = 0.75;
  } else if (src.name === "coat") {
    std.color.set("#ffffff");
    std.opacity = 0.22;
  }
  if (phys.isMeshPhysicalMaterial && phys.transmission > 0) {
    phys.transmission = 0;
    phys.transparent = true;
  }
  if (src.transparent) {
    src.depthWrite = false;
    // one pass for a double-sided film or pane, not three's back-then-front two
    src.forceSinglePass = true;
  }
  src.needsUpdate = true;
  return src;
}

/**
 * A copy of a geometry with float positions, normals and uvs: the file's are
 * quantised (KHR_mesh_quantization, int16 normalised), and baking a node's
 * transform into those would clamp every vertex that ends up outside ±1.
 */
function floatGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "uv"]) {
    const a = src.getAttribute(name);
    if (!a) continue;
    const n = a.count;
    const size = a.itemSize;
    const arr = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      arr[i * size] = a.getX(i);
      if (size > 1) arr[i * size + 1] = a.getY(i);
      if (size > 2) arr[i * size + 2] = a.getZ(i);
      if (size > 3) arr[i * size + 3] = a.getW(i);
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  if (src.index) out.setIndex(Array.from(src.index.array));
  if (!out.getAttribute("normal")) out.computeVertexNormals();
  return out;
}

/**
 * Which way a wheel rolls, as an angle about y from +z (towards +x): the
 * major axis of its vertices in the ground plane (a tyre is round in the
 * plane it rolls in and narrow across it).
 */
function rollingDirection(geos: THREE.BufferGeometry[]): number {
  let n = 0;
  let mx = 0;
  let mz = 0;
  for (const g of geos) {
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      mx += p.getX(i);
      mz += p.getZ(i);
      n++;
    }
  }
  if (!n) return 0;
  mx /= n;
  mz /= n;
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (const g of geos) {
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const dx = p.getX(i) - mx;
      const dz = p.getZ(i) - mz;
      xx += dx * dx;
      xz += dx * dz;
      zz += dz * dz;
    }
  }
  // the major axis of [[zz, xz], [xz, xx]], as an angle from z towards x
  return 0.5 * Math.atan2(2 * xz, zz - xx);
}

/** Split a geometry's triangles by which side of x = 0 their middle lies: [+x (left), -x (right)]. */
function splitByX(geo: THREE.BufferGeometry): [THREE.BufferGeometry | null, THREE.BufferGeometry | null] {
  const flat = geo.index ? geo.toNonIndexed() : geo;
  const pos = flat.getAttribute("position");
  const names = Object.keys(flat.attributes);
  const buckets: number[][][] = [names.map(() => []), names.map(() => [])];
  for (let t = 0; t < pos.count; t += 3) {
    const cx = pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2);
    const b = buckets[cx >= 0 ? 0 : 1]!;
    names.forEach((name, ai) => {
      const a = flat.getAttribute(name);
      const arr = b[ai]!;
      for (let k = 0; k < 3; k++) for (let c = 0; c < a.itemSize; c++) arr.push(a.getComponent(t + k, c));
    });
  }
  if (flat !== geo) flat.dispose();
  return buckets.map((b) => {
    if (!b[0]!.length) return null;
    const g = new THREE.BufferGeometry();
    names.forEach((name, ai) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(b[ai]!), geo.getAttribute(name).itemSize)));
    return g;
  }) as [THREE.BufferGeometry | null, THREE.BufferGeometry | null];
}

function yawQuat(heading: number) {
  return { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
}
