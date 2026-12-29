import * as THREE from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import { advance, clock, setSpeed } from "./core/clock";
import { DynamicResolution } from "./core/resolution";
import { readQuality, type Quality } from "./core/quality";
import { disposeLoaders } from "./core/loaders";
import { Profiler } from "./core/profiler";
import type { System } from "./core/system";
import { SkySystem } from "./render/sky";
import { stockholmTimeOfDay } from "./render/sun";
import { VIEWS, type EngineView } from "./camera/views";
import { Ferry } from "./actors/ferry";
import { CityAudio } from "./actors/city-audio";
import { Crowd } from "./actors/city-people";
import { Shadows } from "./render/shadows";
import { updateContacts } from "./render/contacts";
import { Pipeline } from "./render/pipeline";
import { Mirrors } from "./render/mirrors";
import { Water } from "./render/water";
import { Clouds } from "./render/clouds";
import { Weather, type WeatherKind } from "./render/weather";
import { world as worldUniforms } from "./render/uniforms";
import { OsmCity, type CityData } from "./city/osm-city";
import { lampLit } from "./city/lamp-light";
import { Walker, type Pose, type WalkerInfo } from "./actors/walker";
import { Others, type OtherPlayer } from "./actors/others";
import { nearestSitSpot, SIT_REACH, sitSpots, type SitSpot } from "./actors/sit-spots";
import { Car, REACH, type CarInfo } from "./actors/car";
import { pickCar, type Garage } from "./actors/garage";
import { CityPhysics, loadRapier } from "./physics/city-physics";
import { addFurnitureColliders } from "./physics/furniture";
import { Props } from "./physics/props";
import { RoadIndex, applyRoads, type RoadsData } from "./city/road-plan";
import { groundAt } from "./city/terrain";
import { softGround } from "./city/soft-ground";

/**
 * The city's renderer.
 *
 * Plain three, one loop, no React. React mounts it once on a canvas and reads
 * back what it needs through `onStatus`, a few times a second; nothing the
 * engine does per frame goes near React state.
 */
export interface EngineStatus {
  fps: number;
  frameMs: number;
  calls: number;
  /** the clock's instant, epoch ms */
  t: number;
  /** radians above the horizon */
  sunElevation: number;
  /** metres from the camera to the point it orbits */
  distance: number;
  /** the key to press here, if there is one: `E — drive` beside the car, `E — get out` in it */
  hint: string | null;
  /** on foot, at the wheel, or over the map */
  mode: "walk" | "drive" | "map";
  /** at the wheel: the speed, the gear (0 in reverse), and the limit of the road one is on, if it has one */
  drive: { kmh: number; gear: number; rpm: number; redline: number; limit: number | null; car: string } | null;
}

type Vec3 = [number, number, number];

export interface Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly quality: Quality;
  readonly sound: CityAudio["state"];
  readonly ready: boolean;
  readonly mode: EngineStatus["mode"];
  /** Live coordinates for the minimap, without copying an actor's full state each frame. */
  readonly focus: { readonly x: number; readonly z: number };
  /** the point the map camera orbits */
  readonly target: THREE.Vector3;
  setView(name: EngineView, instant?: boolean): void;
  /** Place the map camera outright (the capture scripts' `setPose`). */
  setPose(position: Vec3, target: Vec3): void;
  /**
   * Fly the map camera there, smoothly: to look at `target` from `from` — a
   * camera position, or a distance back along the way it looks now (at a pitch
   * that sees the roofs). Any drag or wheel on the map ends the flight.
   */
  flyTo(target: Vec3, from: Vec3 | number): void;
  /** Move the clock to a Stockholm wall-clock time of day (0..1) on its current date. */
  setTimeOfDay(fraction: number): void;
  onStatus(fn: (s: EngineStatus) => void): () => void;
  /** the city, once built */
  readonly city: OsmCity;
  /** how many passers-by are drawn as each character this frame (empty until they load), for the probes */
  characterCounts(): Record<string, number>;
  /** the street crowd's positions, for the capture scripts */
  people(): ReturnType<Crowd["list"]>;
  /** Force a weather, or null to let the day decide (render/weather.ts). */
  setWeather(kind: WeatherKind | null): void;
  /**
   * Walk the city (`P`; actors/walker.ts): on, off, or the other way from now.
   * Resolves once the walker is standing.
   */
  walk(on?: boolean): Promise<void>;
  /** the walker, for the capture scripts: where it is, and its emotes to hand */
  readonly walker: WalkerInfo & { look(yaw: number, pitch?: number): void; teleport(x: number, z: number): void; wave(): void; sit(on?: boolean): void; dance(on?: boolean): void; setPhoto(on?: boolean): void };
  /** the nearest place to sit (actors/sit-spots.ts) and how far off it is; `2` takes one within `SIT_REACH` */
  nearestSitSpot(x: number, z: number): (SitSpot & { distance: number }) | null;
  /** photo mode (H): the HUD away, the camera free */
  readonly photoMode: boolean;
  /** called with their id when the player clicks another's name tag (and waves at them); none until someone sets it */
  onWaveAt: ((id: string) => void) | null;
  /**
   * Drive the car (actors/car.ts), when the engine was given one: on (from the
   * map, or from the walker standing by it), off (out by the door, walking),
   * or the other way from now. Resolves once the change is made.
   */
  drive(on?: boolean): Promise<void>;
  /** Swap the car for another of the garage's, where it stands (`G`); the next one without an id. Resolves with its id. */
  changeCar(id?: string): Promise<string | null>;
  /** the car, for the capture scripts: null when the engine has none */
  readonly car: (CarInfo & { press(code: string, down: boolean): void; teleport(x: number, z: number, heading?: number): void; groundAt(x: number, z: number, from?: number): number | null }) | null;
  /** Credits owed on screen for what is in the scene now (the car's model). */
  credits(): string[];
  /**
   * The player as the room should see them: where they stand (at the wheel, where the
   * car is), which way they face and what they are doing. Null before the walker is in.
   */
  self(): PlayerPose | null;
  /** the other players (actors/others.ts): the room as of server time `at` */
  setOthers(players: OtherPlayer[], at: number, serverNow?: number): void;
  /** what another player said, over their head */
  sayOther(id: string, text: string): void;
  /** the chat box has the keyboard: the walker lets every key go by while this is on */
  setTyping(typing: boolean): void;
  /** the other players, for the probes */
  readonly others: { count(): number; list(): ReturnType<Others["list"]> };
  dispose(): void;
}

export interface PlayerPose {
  vehicle?: string;
  x: number;
  y: number;
  z: number;
  facing: number;
  anim: Pose;
}

export interface EngineOptions {
  /** Gamla Stan from OpenStreetMap (`world/gamla-stan.json`) */
  gamlaStan: CityData;
  /** the player's figure: a glTF URL (actors/looks.ts); the stock walker without one */
  model?: string;
  /** the player's name, over their head */
  name?: string;
  /** Initial actor or physics assets failed to load. */
  onLoadError?: (error: unknown) => void;
  /** how the roads are laid out (`world/roads.json`, city/road-plan.ts); without it they are plain ribbons */
  roads?: RoadsData;
  /** the cars there are to drive (`world/cars.json`, actors/garage.ts); without any, E and C do nothing */
  garage?: Garage;
  /** the car to start with, by id (`?car=` overrides it) */
  car?: string | null;
  /** a car was chosen: the page remembers it */
  onCar?: (id: string) => void;
  /** how many passers-by walk the streets (actors/city-people.ts); `?crowd=` overrides it */
  crowd?: number;
}

/** Frames rendered before the engine calls itself ready: shaders compiled, env baked, shadows drawn. */
const READY_FRAMES = 30;
/** After this long without input the map drops to IDLE_FPS, unless in snap mode. */
const IDLE_AFTER_MS = 2500;
const IDLE_FPS = 30;
const STATUS_EVERY_MS = 250;
/** the speedometer wants to be quicker */
const STATUS_DRIVING_MS = 80;
const DEFAULT_CROWD = 80;

export function createEngine(canvas: HTMLCanvasElement, opts: EngineOptions): Engine {
  const url = new URLSearchParams(window.location.search);
  const quality = readQuality(window.location.search);
  const snap = url.get("snap") === "1";
  const data = opts.gamlaStan;
  // the roads' lanes, kerbs and widths, before anything reads the streets
  if (opts.roads) applyRoads(data, opts.roads);
  const roads = new RoadIndex(data);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: quality.antialias,
    powerPreference: "high-performance",
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Khronos PBR Neutral keeps base colours true under daylight, where AgX
  // washed the plaster tints out to white (the tints are the town's colour)
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 0.5;
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 30_000);
  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 8;
  controls.maxDistance = 1800;

  // the clock: the real present by default, or the moment the URL asks for (`?date=`, `?t=`, `?speed=`)
  const date = url.get("date");
  clock.t = date && !Number.isNaN(Date.parse(date)) ? Date.parse(date) + 12 * 3_600_000 : Date.now();
  setSpeed(Number(url.get("speed") ?? 1) || 1);
  const t = url.get("t");
  if (t !== null && !Number.isNaN(parseFloat(t))) clock.t = stockholmTimeOfDay(clock.t, parseFloat(t));

  const shadows = new Shadows(scene, camera, quality);
  const prepare = (m: THREE.Material) => shadows.prepare(m);
  const prepareActor = (m: THREE.Material) => {
    if (m instanceof THREE.MeshStandardMaterial) lampLit(m);
    prepare(m);
  };
  const sky = new SkySystem(renderer, scene, quality, shadows);
  const ferry = new Ferry(quality.waves, prepare, url.get("start") === "quay");
  scene.add(ferry.root);
  const water = new Water(
    data.islands.map((i) => i.outline),
    quality, ferry.pose,
  );
  prepare(water.material);
  scene.add(water.mesh, water.far);
  // the water holds the sky's map itself, so its own (stronger) envMapIntensity applies
  sky.onEnvironment = (env) => {
    water.material.envMap = env;
    (water.far.material as THREE.MeshStandardMaterial).envMap = env;
    water.material.needsUpdate = true;
    (water.far.material as THREE.MeshStandardMaterial).needsUpdate = true;
  };
  const clouds = quality.cloudSteps > 0 ? new Clouds(quality.cloudSteps) : null;
  if (clouds) scene.add(clouds.mesh);
  const weather = new Weather(sky, clouds, camera, quality, window.location.search);
  scene.add(weather.object);
  // ?ground=scan keeps the photo-scanned street stone; by default the drawn Stockholm granite (scripts/city/ground.mjs)
  const planted = { grass: "grass_gen", bed: "bed_gen", asphalt: "asphalt_gen" };
  const groundSets = url.get("ground") === "scan" ? { quay: "stone", ...planted } : { cobble: "cobble_gen", stone: "stone_gen", quay: "quay_gen", ...planted };
  const city = new OsmCity(renderer, data, prepare, groundSets, { mirror: quality.streetMirror > 0, furniture: quality.furniture });
  city.camera = camera;
  scene.add(city.root);
  // the passers-by (actors/city-people.ts): `?crowd=0` empties the streets, `?light` too
  const crowdCount = url.has("light") ? 0 : Number(url.get("crowd") ?? opts.crowd ?? DEFAULT_CROWD) || 0;
  const crowd = crowdCount > 0 ? new Crowd(renderer, data, camera, crowdCount, prepareActor, city.street?.benches) : null;
  if (crowd) scene.add(crowd.root);
  const pipeline = new Pipeline(renderer, scene, camera, quality, sky, shadows);
  const mirrors = new Mirrors(renderer, scene, camera, quality, city, {
    // under the water's mirror nothing of the water itself; and what is too small or too thin to be missed there
    water: [water.mesh, water.far, weather.object, ...(crowd ? [crowd.root] : [])],
    street: [weather.object, water.mesh, water.far],
  });
  const systems: System[] = [weather, sky, city, ferry, ...(crowd ? [crowd] : []), water, ...(clouds ? [clouds] : [])];
  const profiler = new Profiler(renderer, url.has("stats"));

  // The city's physics, one world for everyone in it: the walker and the car meet in it (the car stops
  // for the walker, the walker walks round it). Built on first use, on the lie of the land (city/terrain.ts):
  // the bridges' decks meet the ground where they land, so wheels and feet roll straight on; with the
  // street furniture (physics/furniture.ts) for both.
  let physics: Promise<CityPhysics> | null = null;
  // what a car can knock over (physics/props.ts)
  let props: Props | null = null;
  const cityPhysics = () =>
    (physics ??= loadRapier().then((R) => {
      const p = new CityPhysics(R, data);
      // and the trees' trunks and the lantern posts, where the city draws them (physics/furniture.ts)
      addFurnitureColliders(R, p.world, city.furniture());
      if (city.street) props = new Props(R, p.world, city.street.movables);
      return p;
    }));

  // the player: on foot on Stortorget from the start (`?walk=0` opens on the map instead); P or Esc gives the map
  const limitShadow = (at: THREE.Object3D, reach: number, casters: THREE.Object3D[]) => shadows.limit(at, reach, casters);
  // the benches and kerbs (actors/sit-spots.ts): `2` within reach of one sits on it
  const spots = sitSpots(data, city.street?.benches);
  const availableSeat = (x: number, z: number) => {
    const s = nearestSitSpot(spots, x, z, others.seatedAt);
    return s && s.distance <= SIT_REACH ? s : null;
  };
  const sitSpot = (x: number, z: number) => {
    const s = nearestSitSpot(spots, x, z);
    return s && s.distance <= SIT_REACH ? s : null;
  };
  // a click on another's name tag: a wave at them, and a word to whoever listens (`onWaveAt`)
  const tagClick = (ndcX: number, ndcY: number) => {
    const id = others.pick(ndcX, ndcY);
    if (!id) return false;
    walker.wave();
    engine.onWaveAt?.(id);
    return true;
  };
  const soft = softGround(data);
  const sound = new CityAudio(data, soft, !!crowd);
  const walker = new Walker({ onStep: sound.step.bind(sound), scene, camera, canvas, renderer, data, prepare: prepareActor, physics: cityPhysics, limitShadow, model: opts.model, name: opts.name, sitSpot: availableSeat, onClick: tagClick });
  // and a car to drive, if the engine was given one: E beside it gets in, C from the map (or `?drive=1`) goes straight to it
  // and everyone else in the room, as the presence server reports them (actors/others.ts)
  const others = new Others({ garage: opts.garage, scene, camera, renderer, data, prepare: prepareActor, limitShadow, sitSpot });
  const first = opts.garage ? pickCar(opts.garage, url.get("car") ?? opts.car ?? null) : null;
  const car = first ? new Car({ spec: first, stepped: () => props?.update(), scene, camera, canvas, renderer, prepare: prepareActor, physics: cityPhysics, limitShadow, soft }) : null;
  if (pipeline.air) pipeline.air.beam = () => car?.beam ?? null;
  const ORBIT_NEAR = camera.near;
  const ORBIT_FOV = camera.fov;
  // Keep the walker's whole stride in frame at the default follow distance.
  const WALK_FOV = 50;
  /** on foot or at the wheel: near enough for a camera backed against a wall, far enough to keep depth precision */
  const WALK_NEAR = 0.2;
  /**
   * Depth precision follows the near plane: with it at 0.5 m and the city 600 m off, layers a few
   * centimetres apart (paving over ground, asphalt over setts, stone dressing on a wall) share a
   * depth value and flicker. Over the map the near plane moves out with the camera's distance —
   * nothing is ever nearer than a small share of it — and is only re-set when it has moved enough
   * to matter, since the shadow cascades are refitted with it.
   */
  const fitNear = () => {
    const want = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) * 0.02, ORBIT_NEAR, 25);
    if (Math.abs(want - camera.near) / camera.near < 0.2) return;
    camera.near = want;
    camera.updateProjectionMatrix();
    shadows.resize();
  };
  /** the camera back to the map: up and back from `at`, along the way it was looking, orbiting that spot */
  const toOrbit = (at: THREE.Vector3) => {
    glideFrom.t = Infinity;
    glideFrom.own = 0;
    camera.near = ORBIT_NEAR;
    camera.fov = ORBIT_FOV;
    const back = new THREE.Vector3().subVectors(camera.position, at).setY(0);
    if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
    back.normalize();
    // See over the nearest roofs even when starting in a narrow lane.
    camera.position.set(at.x + back.x * 42, at.y + 100, at.z + back.z * 42);
    controls.target.copy(at);
    controls.enabled = true;
    controls.update();
  };
  const walk = async (on = !walker.active && walker.state !== "loading") => {
    if (on) {
      if (walker.state !== "off" || car?.active || switching) return;
      endFlight();
      controls.enabled = false;
      // the car is parked somewhere to be found
      void car?.preload();
      if (url.get("start") === "quay" && !walker.info.figureHeight) {
        const seat = nearestSitSpot(spots, 342, -1);
        if (seat) await walker.enter(new THREE.Vector3(seat.x, groundAt(seat.x, seat.z) + 0.1, seat.z), seat.facing);
        else await walker.enter();
      } else await walker.enter();
      camera.fov = WALK_FOV;
      // a camera a few metres from a wall needs a nearer near plane than one over the rooftops
      camera.near = WALK_NEAR;
    } else {
      if (!walker.active) return;
      // out to the map: the walker stays where they stood, so you can find yourself from above
      toOrbit(walker.exit(true).clone());
    }
    camera.updateProjectionMatrix();
    shadows.resize();
  };
  let switching = false;
  // Getting in or out, the camera glides from where it was (behind the walker, or behind the car) to where
  // the other one wants it, over GLIDE_MS, instead of cutting: both cameras set the whole pose every frame,
  // so the glide is laid over whatever the new one sets, easing from the old pose to it.
  const GLIDE_MS = 500;
  // (the field of view the new camera set is put back before it next runs, so it never sees the glide's)
  const glideFrom = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 0, own: 0, t: Infinity };
  const glideP = new THREE.Vector3();
  const glideQ = new THREE.Quaternion();
  const glide = (fov = camera.fov) => {
    glideFrom.pos.copy(camera.position);
    glideFrom.quat.copy(camera.quaternion);
    glideFrom.fov = fov;
    glideFrom.t = 0;
    glideFrom.own = 0;
  };
  const gliding = () => glideFrom.t < GLIDE_MS && !!(walker.active || car?.active);
  const glideOver = (dt: number) => {
    if (!gliding()) return;
    glideFrom.t += dt;
    const u = THREE.MathUtils.smootherstep(glideFrom.t / GLIDE_MS, 0, 1);
    glideP.copy(camera.position);
    camera.position.lerpVectors(glideFrom.pos, glideP, u);
    glideQ.copy(camera.quaternion);
    camera.quaternion.copy(glideFrom.quat).slerp(glideQ, u);
    glideFrom.own = camera.fov;
    camera.fov = THREE.MathUtils.lerp(glideFrom.fov, camera.fov, u);
    camera.updateProjectionMatrix();
  };
  const unglide = () => {
    if (!glideFrom.own) return;
    camera.fov = glideFrom.own;
    glideFrom.own = 0;
    camera.updateProjectionMatrix();
  };
  const drive = async (on = !car?.active) => {
    if (!car || switching) return;
    switching = true;
    try {
      if (on) {
        if (car.active) return;
        endFlight();
        controls.enabled = false;
        if (walker.active) glide();
        // From the map the walker is still visible and has a live collider.
        walker.exit();
        await car.enter();
        camera.near = WALK_NEAR;
      } else {
        if (!car.active) return;
        // out by the door and on foot
        const { door, heading, fov } = await car.leave();
        car.restoreFov();
        glide(fov);
        // facing the way the car does, the camera behind the walker
        await walker.enter(door, heading);
        camera.fov = WALK_FOV;
        camera.near = WALK_NEAR;
      }
      camera.updateProjectionMatrix();
      shadows.resize();
    } finally {
      switching = false;
    }
  };
  /** another of the garage's cars in this one's place */
  const changeCar = async (id?: string): Promise<string | null> => {
    const all = opts.garage?.cars ?? [];
    if (!car || switching || !all.length) return car?.spec.id ?? null;
    const next = id ? all.find((c) => c.id === id) : all[(all.findIndex((c) => c.id === car.spec.id) + 1) % all.length];
    if (!next) return car.spec.id;
    switching = true;
    try {
      await car.change(next);
      opts.onCar?.(next.id);
    } finally {
      switching = false;
    }
    return car.spec.id;
  };
  /** Esc from the driver's seat: stop, park, and back to the map over the car */
  const parkToMap = async () => {
    if (!car?.active || switching) return;
    switching = true;
    try {
      const { door, heading } = await car.leave();
      car.restoreFov();
      await walker.enter(door, heading);
      walker.exit(true);
      toOrbit(car.position.clone());
      camera.updateProjectionMatrix();
      shadows.resize();
    } finally {
      switching = false;
    }
  };
  /** is the walker standing near enough to the car to get in */
  const byCar = () => {
    if (!walker.active || !car?.loaded || !car.root.visible || car.active) return false;
    const { x, z } = walker.feet;
    return Math.hypot(x - car.position.x, z - car.position.z) < REACH;
  };
  /** the middle of the nearest street wide enough for the car, and its heading, near (x, z) */
  const roadSpot = (x: number, z: number): { x: number; z: number; heading: number } | null => {
    let best: { x: number; z: number; heading: number; d: number } | null = null;
    for (const st of data.streets) {
      if (st.width < 4 || st.steps || st.bridge) continue;
      for (let i = 1; i < st.points.length; i++) {
        const [ax, az] = st.points[i - 1]!;
        const [bx, bz] = st.points[i]!;
        const dx = bx - ax;
        const dz = bz - az;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1) continue;
        const t = Math.max(0.1, Math.min(0.9, ((x - ax) * dx + (z - az) * dz) / l2));
        const px = ax + dx * t;
        const pz = az + dz * t;
        const d = Math.hypot(px - x, pz - z);
        if (!best || d < best.d) best = { x: px, z: pz, heading: Math.atan2(dx, dz), d };
      }
    }
    return best;
  };
  /** on foot and far from the car: bring it to the street beside the walker, and get in */
  const fetchCar = async () => {
    if (!car || !walker.active || switching) return;
    await car.preload();
    const [x, , z] = walker.info.position;
    const spot = roadSpot(x, z);
    if (spot) car.teleport(spot.x, spot.z, spot.heading);
    await drive(true);
  };
  const more = (opts.garage?.cars.length ?? 0) > 1;
  const hint = () => {
    if (car?.state === "driving") return `E — get out${more ? " · G — next car" : ""}`;
    if (!walker.active || walker.photoMode) return null;
    if (walker.seated) return "2 — stand up";
    const spot = availableSeat(walker.feet.x, walker.feet.z);
    const sitHint = spot ? (spot.kind === "bench" ? "2 — sit on bench" : "2 — sit by the water") : null;
    if (car && byCar()) return `E — drive the ${car.spec.name}${sitHint ? ` · ${sitHint}` : ""}`;
    if (sitHint) return sitHint;
    return car ? "E — call the car" : null;
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (e.repeat) return;
    if (e.code === "KeyN") sound.toggle();
    else if (e.code === "KeyP" && !car?.active) void walk();
    else if ((e.code === "KeyE" || e.code === "KeyF") && car) {
      // E always does something: out if driving, in if beside the car; on foot and far from it, the
      // car is brought to the nearest street beside you; from the map, straight into the driver's seat
      if (car.active) void drive(false);
      else if (byCar()) void drive(true);
      else if (walker.active) void fetchCar();
      else if (walker.state !== "loading") void drive(true);
    } else if (e.code === "KeyC" && car && !car.active && !walker.active && walker.state !== "loading") void drive(true);
    else if (e.code === "KeyG" && car?.active && more) void changeCar();
    else if (e.code === "Escape" && document.pointerLockElement !== canvas) {
      if (walker.active) void walk(false);
      else if (car?.active) void parkToMap();
    }
  };
  window.addEventListener("keydown", onKey);

  const dash = (c: Car) => {
    const i = c.info;
    const [x, , z] = i.position;
    return { kmh: Math.abs(i.kmh), gear: i.gear, rpm: i.rpm, redline: c.spec.redline, limit: roads.at(x, z, 1)?.way.speed ?? null, car: c.spec.name };
  };
  const listeners = new Set<(s: EngineStatus) => void>();

  /** the map camera on its way somewhere (`flyTo`), eased from where it was */
  let flight: { p0: THREE.Vector3; t0: THREE.Vector3; p1: THREE.Vector3; t1: THREE.Vector3; start: number; ms: number; arc: number } | null = null;
  const flyTo = (target: Vec3, from: Vec3 | number) => {
    if (!controls.enabled) return;
    const t1 = new THREE.Vector3(...target);
    let p1: THREE.Vector3;
    if (typeof from === "number") {
      // from the side it looks from now, down at about 35°: the roofs and the street walls both show
      const back = new THREE.Vector3().subVectors(camera.position, controls.target).setY(0);
      if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
      back.normalize();
      const pitch = 0.62;
      p1 = t1.clone().addScaledVector(back, Math.cos(pitch) * from).setY(t1.y + Math.sin(pitch) * from);
    } else p1 = new THREE.Vector3(...from);
    const travel = camera.position.distanceTo(p1);
    flight = {
      p0: camera.position.clone(),
      t0: controls.target.clone(),
      p1,
      t1,
      start: performance.now(),
      ms: Math.min(2400, 700 + travel * 1.4),
      // a long way goes up and over, not through the roofs
      arc: Math.min(220, travel * 0.25),
    };
    markInput();
  };
  const fly = (now: number) => {
    if (!flight) return;
    const k = Math.min(1, (now - flight.start) / flight.ms);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    camera.position.lerpVectors(flight.p0, flight.p1, e);
    camera.position.y += Math.sin(Math.PI * e) * flight.arc;
    controls.target.lerpVectors(flight.t0, flight.t1, e);
    lastInput = now;
    if (k >= 1) flight = null;
  };
  const endFlight = () => (flight = null);
  canvas.addEventListener("pointerdown", endFlight);
  canvas.addEventListener("wheel", endFlight, { passive: true });
  // over another's name tag the cursor is a hand: a click there waves at them (the walker's `onClick`)
  const onHover = (e: PointerEvent) => {
    let want = "";
    if (walker.active && document.pointerLockElement !== canvas) {
      const r = canvas.getBoundingClientRect();
      if (others.pick(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)) want = "pointer";
    }
    if (canvas.style.cursor !== want) canvas.style.cursor = want;
  };
  canvas.addEventListener("pointermove", onHover);
  let frames = 0;
  let last = 0;
  let lastDrawn = 0;
  let lastStatus = 0;

  const setView = (name: EngineView) => {
    const pose = VIEWS[name] ?? VIEWS.home;
    camera.position.set(...pose.position);
    controls.target.set(...pose.target);
    controls.update();
    frames = Math.min(frames, READY_FRAMES - 10);
  };
  setView((url.get("view") as EngineView) ?? "home");

  // Keep fixed quality requests and automated captures reproducible.
  const resolution = !snap && !url.has("q") && !url.has("qset") ? new DynamicResolution() : null;
  let photo = false;
  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    const scale = photo ? 1 : resolution?.scale ?? 1;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.dpr) * scale);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    pipeline.setSize(w, h);
    shadows.resize();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  // input keeps the loop at full rate; idle drops it to IDLE_FPS
  let lastInput = performance.now();
  const markInput = () => (lastInput = performance.now());
  const inputs = ["pointerdown", "pointermove", "wheel", "keydown", "touchstart"] as const;
  for (const e of inputs) canvas.addEventListener(e, markInput, { passive: true });

  const tick = (now: number) => {
    const idle = !snap && !walker.active && !car?.active && now - lastInput > IDLE_AFTER_MS;
    if (idle && now - lastDrawn < 1000 / IDLE_FPS - 0.5) return;
    lastDrawn = now;
    const dt = last ? now - last : 16.7;
    last = now;

    if (resolution && frames >= READY_FRAMES && !document.hidden) {
      if (photo !== walker.photoMode) {
        photo = walker.photoMode;
        if (resolution.scale !== 1) resize();
      } else if (!photo && (walker.active || car?.active) && resolution.sample(dt)) resize();
    }
    advance(dt);
    worldUniforms.uTime.value = (clock.t / 1000) % 100_000;
    for (const s of systems) s.update(dt);
    unglide();
    // The walker continues to idle when viewed from above.
    walker.update(dt);
    // the others hear the player from where they stand; over the map, from the camera
    others.update(dt, walker.active ? walker.feet : camera.position, !walker.photoMode);
    // the car steps the physics itself while driven; parked, it only keeps its lamps and pose
    if (car?.loaded) car.showParked(car.active || !others.drivingNear(car.position));
    car?.update(dt);
    sound.update(engine.focus, camera, engine.mode, ferry.root.position);
    updateContacts(walker, car?.root.visible ? car : null);
    glideOver(dt);
    fly(now);
    if (!walker.active && !car?.active) {
      controls.update();
      fitNear();
    }

    profiler.beginFrame();
    mirrors.render(car?.active ? car.position : null);
    pipeline.render(dt);
    profiler.endFrame(dt, now);
    frames++;

    if (now - lastStatus > (car?.active ? STATUS_DRIVING_MS : STATUS_EVERY_MS)) {
      lastStatus = now;
      // among passers-by the player's name shows at any distance, so you can tell which one is you
      if (crowd && walker.active) {
        const { x, z } = walker.feet;
        walker.company = crowd.anyoneNear(x, z, 12);
      }
      if (listeners.size) {
        const status: EngineStatus = {
          fps: 1000 / profiler.frameMs,
          frameMs: profiler.frameMs,
          calls: profiler.calls,
          t: clock.t,
          sunElevation: sky.position.elevation,
          distance: camera.position.distanceTo(controls.target),
          hint: hint(),
          mode: engine.mode,
          drive: car?.active ? dash(car) : null,
        };
        for (const fn of listeners) fn(status);
      }
    }
  };
  renderer.setAnimationLoop(tick);

  // on foot from the first frame, unless the URL asks for the map or the driver's seat
  const start = url.get("drive") === "1" && car ? drive(true) : url.get("walk") !== "0" ? walk(true) : null;
  start?.catch(opts.onLoadError ?? console.error);

  const engine: Engine = {
    renderer,
    scene,
    camera,
    quality,
    target: controls.target,
    get sound() { return sound.state; },
    get ready() {
      return city.ready && frames >= READY_FRAMES && (controls.enabled || walker.active || !!car?.active);
    },
    get mode() {
      return car?.active ? "drive" : walker.active ? "walk" : "map";
    },
    get focus() {
      return car?.active ? car.position : walker.active ? walker.feet : controls.target;
    },
    setView,
    flyTo,
    setPose(position, target) {
      flight = null;
      camera.position.set(...position);
      controls.target.set(...target);
      controls.update();
      frames = Math.min(frames, READY_FRAMES - 10);
    },
    setTimeOfDay(fraction) {
      clock.t = stockholmTimeOfDay(clock.t, fraction);
      frames = Math.min(frames, READY_FRAMES - 10);
    },
    city,
    characterCounts() {
      return crowd?.characters.ready ? crowd.characters.counts() : {};
    },
    people() {
      return crowd?.list() ?? [];
    },
    setWeather(kind) {
      weather.set(kind);
    },
    walk,
    drive,
    changeCar,
    get car() {
      return car ? Object.assign(car.info, { press: (code: string, down: boolean) => car.press(code, down), teleport: (x: number, z: number, heading?: number) => car.teleport(x, z, heading), groundAt: (x: number, z: number, from?: number) => car.groundAt(x, z, from) }) : null;
    },
    credits() {
      const credits = others.credits();
      if (car?.loaded && car.spec.credit) credits.add(car.spec.credit);
      return [...credits];
    },
    self() {
      if (car?.active) {
        const { position, heading } = car.info;
        const [x, y, z] = position;
        return { x, y, z, facing: heading, anim: "idle", vehicle: car.spec.id };
      }
      const info = walker.info;
      // not yet in the world: nothing to report until the figure has stood somewhere
      if (!info.figureHeight) return null;
      const [x, y, z] = info.position;
      return { x, y, z, facing: info.facing, anim: info.anim };
    },
    setOthers(players, at, serverNow) {
      others.set(players, at, serverNow);
    },
    sayOther(id, text) {
      others.say(id, text);
    },
    setTyping(typing) {
      walker.setTyping(typing);
      if (typing) car?.releaseKeys();
    },
    others,
    get walker() {
      return Object.assign(walker.info, {
        look: (yaw: number, pitch?: number) => walker.look(yaw, pitch),
        teleport: (x: number, z: number) => walker.teleport(x, z),
        wave: () => walker.wave(),
        sit: (on?: boolean) => walker.sit(on),
        dance: (on?: boolean) => walker.dance(on),
        setPhoto: (on?: boolean) => walker.setPhoto(on),
      });
    },
    nearestSitSpot(x, z) {
      return nearestSitSpot(spots, x, z);
    },
    get photoMode() {
      return walker.photoMode;
    },
    onWaveAt: null,
    onStatus(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      renderer.setAnimationLoop(null);
      observer.disconnect();
      for (const e of inputs) canvas.removeEventListener(e, markInput);
      canvas.removeEventListener("pointerdown", endFlight);
      canvas.removeEventListener("wheel", endFlight);
      canvas.removeEventListener("pointermove", onHover);
      canvas.style.cursor = "";
      window.removeEventListener("keydown", onKey);
      sound.dispose();
      walker.dispose();
      others.dispose();
      car?.dispose();
      // the shared physics world, once whoever was building it has finished
      void physics?.then((p) => p.dispose());
      controls.dispose();
      for (const s of systems) s.dispose();
      pipeline.dispose();
      mirrors.dispose();
      shadows.dispose();
      profiler.dispose();
      disposeLoaders(renderer);
      renderer.dispose();
      listeners.clear();
    },
  };
  return engine;
}
