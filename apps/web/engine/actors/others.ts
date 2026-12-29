import * as THREE from "three";
import { loadersFor } from "../core/loaders";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { CityData } from "../city/osm-city";
import { walkHeight, type HeightAt } from "../city/walk-height";
import type { System } from "../core/system";
import { loadCarModel, disposeTree } from "./vehicle-asset";
import type { Garage, CarSpec } from "./garage";
import { Emotes } from "./emotes";
import type { SitSpot } from "./sit-spots";
import { lookUrl } from "./looks";
import { dressFigure, figureClips, GAIT, JUMP_POSE, measureClips, playClip, STOCK_CLIP_SPEEDS, type Clip, type ClipMeasure, type Pose } from "./walker";

/**
 * The other players, as the presence server reports them (lib/presence.ts
 * carries the wire; components/EngineWorld.tsx hands each snapshot here).
 *
 * Every figure is a clone of one loaded file per look — the same Mixamo
 * figures the player walks as (actors/looks.ts), dressed and measured once
 * by the walker's own helpers — with a mixer of its own, so fifty of them
 * cost fifty skinned meshes and no more loads than there are looks.
 *
 * **Timing.** The server ticks fifteen snapshots a second (~67 ms apart) with
 * its own clock on each. Each figure keeps the last few and is drawn
 * `DELAY_MS` behind the newest server time, interpolated between the two
 * snapshots either side of that moment: position lerped, facing slerped the
 * short way round. The server's clock is mapped onto ours by the clock the
 * presence client keeps (`set`'s `serverNow`), or failing that by a smoothed
 * offset from each snapshot's own arrival. A figure nothing has been heard
 * from for `STALE_MS` stands still, idling.
 *
 * **Feet.** The legs run at the speed the figure really covers the ground
 * between its interpolated positions, over the stride measured on its clips,
 * as the walker's do: no skating at any pace.
 *
 * **Emotes.** A `wave`, `sit` or `dance` on the wire is posed by hand on the
 * clone's rig (actors/emotes.ts), exactly as the walker poses its own: a wave
 * starts when the anim turns to `wave` and runs its course; a sit holds.
 *
 * **Earshot.** What someone says shows over their head only within `EARSHOT`
 * of the player (the chat panel keeps every line); a click on a name tag
 * (`pick`) is how the player waves at them.
 *
 * `update` allocates nothing (rule 2): scratch lives on the instance.
 */

/** drawn this far behind the newest snapshot, so there is nearly always a next one to interpolate towards */
const DELAY_MS = 100;
/** snapshots kept per figure: enough to bracket DELAY_MS at the tick rate, with slack for a burst */
const KEEP = 4;
/** nothing heard for this long: stand still */
const STALE_MS = 2000;
/** the most figures drawn (the room's cap) */
const CAP = 50;
/** a reported height this far off the ground is a laggy figure, and is set down */
const GROUND_SLACK = 1;
/** the figure stands this much above the ground it is drawn on, as the walker is (actors/walker.ts FIGURE_LIFT) */
const FIGURE_LIFT = 0.04;
/** a name tag is read out to this far; the sprite grows with distance beyond TAG_NEAR so it keeps its size on screen */
const TAG_FAR = 40;
const TAG_NEAR = 8;
/** a chat bubble shows this long */
const BUBBLE_MS = 6000;
const BUBBLE_WRAP = 28;
const BUBBLE_LINES = 3;
/** a chat bubble shows only this near the player, m */
const EARSHOT = 30;

/** what one player is, on the wire and in the square */
export interface OtherPlayer {
  vehicle?: string;
  id: string;
  name: string;
  look: string;
  x: number;
  y: number;
  z: number;
  facing: number;
  anim: Pose;
}

export interface OthersOptions {
  garage?: Garage;
  sitSpot?: (x: number, z: number) => SitSpot | null;
  scene: THREE.Scene;
  camera: THREE.Camera;
  renderer: THREE.WebGLRenderer;
  data: CityData;
  /** set a material up for the shadow cascades (render/shadows.ts) */
  prepare: (m: THREE.Material) => void;
  /** cast these meshes' shadows only into the cascades near `at` (render/shadows.ts `limit`) */
  limitShadow?: (at: THREE.Object3D, reach: number, casters: THREE.Object3D[]) => () => void;
}

/** one look's file, loaded and measured once; every figure of that look is a clone of `scene` */
interface LookAsset {
  scene: THREE.Object3D;
  clips: Map<Clip, THREE.AnimationClip>;
  heldJump: boolean;
  measure: Partial<Record<Clip, ClipMeasure>>;
  walkSpeed: number;
  runSpeed: number;
  height: number;
  mats: THREE.MeshStandardMaterial[];
}

interface Sample {
  vehicle?: string;
  at: number;
  x: number;
  y: number;
  z: number;
  facing: number;
  anim: Pose;
}

class Figure {
  readonly root = new THREE.Group();
  look: string;
  /** the clone and its mixer, once the look has loaded */
  private model: THREE.Object3D | null = null;
  vehicle?: string;
  requested?: string;
  car?: THREE.Object3D;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private readonly weights: Record<Clip, number> = { idle: 1, walk: 0, run: 0, jump: 0, dance: 0 };
  private asset: LookAsset | null = null;
  private unlimit: (() => void) | null = null;
  private phase = 0;
  private groundSpeed = 0;
  private airTime = 0;
  /** the ring of recent snapshots, oldest first */
  private readonly samples: Sample[] = [];
  /** local ms of the last snapshot that reached this figure */
  heard = 0;
  /** where the figure is drawn now (interpolated), and its facing */
  readonly pos = new THREE.Vector3();
  facing = 0;
  anim: Pose = "idle";
  /** the anim the frame before: a wave starts on the turn to `wave` */
  private lastAnim: Pose = "idle";
  /** the emotes posed on the clone's rig (actors/emotes.ts), once dressed */
  private emotes: Emotes | null = null;
  // the tag
  private readonly canvas = document.createElement("canvas");
  private readonly tagTexture: THREE.CanvasTexture;
  readonly tag: THREE.Sprite;
  private bubble: string[] | null = null;
  private bubbleUntil = 0;
  /** the bubble is drawn: the player is within earshot */
  private bubbleHeard = false;
  private readonly prev = new THREE.Vector3();

  constructor(
    readonly id: string,
    readonly name: string,
    look: string,
  ) {
    this.look = look;
    this.root.name = `other:${name}`;
    this.canvas.width = 384;
    this.canvas.height = 192;
    this.tagTexture = new THREE.CanvasTexture(this.canvas);
    this.tagTexture.colorSpace = THREE.SRGBColorSpace;
    this.drawTag();
    const mat = new THREE.SpriteMaterial({ map: this.tagTexture, transparent: true, depthWrite: false, fog: false, toneMapped: false });
    mat.name = "other-name";
    this.tag = new THREE.Sprite(mat);
    this.tag.name = `other:${name}:tag`;
    // whose it is, for a click on it (`Others.pick`)
    this.tag.userData.id = id;
    // the sprite grows upward from its foot: the name sits just over the head, a bubble above the name
    this.tag.center.set(0.5, 0);
    this.tag.position.y = 1.76 + 0.15;
    this.tag.renderOrder = 10;
    this.root.add(this.tag);
  }

  /** Give the figure its body, once its look has loaded. */
  dress(asset: LookAsset, limitShadow: OthersOptions["limitShadow"]) {
    if (this.model) return;
    this.asset = asset;
    const model = cloneSkeleton(asset.scene);
    this.model = model;
    this.root.add(model);
    const casters: THREE.Object3D[] = [];
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.castShadow) casters.push(m);
    });
    this.unlimit = limitShadow?.(this.root, 6, casters) ?? null;
    this.mixer = new THREE.AnimationMixer(model);
    this.emotes = new Emotes(model);
    for (const [name, clip] of asset.clips) this.actions.set(name, playClip(this.mixer, name, clip));
    this.tag.position.y = asset.height + 0.15;
  }

  push(s: Sample, now: number) {
    const last = this.samples[this.samples.length - 1];
    // the roster's own copy of a position (joined, welcome) carries no time: it is placed as of now
    if (last && s.at <= last.at) return;
    if (this.samples.length >= KEEP) this.samples.shift();
    this.samples.push(s);
    this.heard = now;
    if (this.samples.length === 1) {
      this.pos.set(s.x, s.y, s.z);
      this.facing = s.facing;
      this.anim = s.anim;
    }
  }

  /** Where the figure is at server time `t`: between the two snapshots either side of it, or held at an end. */
  sample(t: number, stale: boolean) {
    const n = this.samples.length;
    if (n === 0) return;
    const newest = this.samples[n - 1]!;
    if (stale || n === 1 || t >= newest.at) {
      this.pos.set(newest.x, newest.y, newest.z);
      this.facing = newest.facing;
      this.vehicle = newest.vehicle;
      this.anim = stale ? "idle" : newest.anim;
      return;
    }
    let i = n - 1;
    while (i > 0 && this.samples[i - 1]!.at > t) i--;
    const b = this.samples[i]!;
    if (i === 0) {
      this.pos.set(b.x, b.y, b.z);
      this.facing = b.facing;
      this.vehicle = b.vehicle;
      this.anim = b.anim;
      return;
    }
    const a = this.samples[i - 1]!;
    const u = THREE.MathUtils.clamp((t - a.at) / Math.max(b.at - a.at, 1), 0, 1);
    this.pos.set(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u);
    // the short way round
    let d = b.facing - a.facing;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.facing = a.facing + d * u;
    this.vehicle = u < 0.5 ? a.vehicle : b.vehicle;
    this.anim = u < 0.5 ? a.anim : b.anim;
  }

  /** Pose the figure for this frame: at `pos`, facing `facing`, its legs keeping pace with the ground it covers. */
  animate(dt: number, heightAt: HeightAt, sitSpot: OthersOptions["sitSpot"]) {
    if (this.model) this.model.visible = !this.car;
    if (this.car) {
      this.prev.copy(this.pos);
      this.root.position.copy(this.pos);
      this.root.rotation.y = this.facing;
      this.tag.position.y = 1.3;
      return;
    }
    this.tag.position.y = (this.asset?.height ?? 1.76) + 0.15;
    // a laggy or badly reported height is set down on the city's ground
    const ground = heightAt(this.pos.x, this.pos.z);
    if (Math.abs(this.pos.y - ground) > GROUND_SLACK) this.pos.y = ground;
    const moved = dt > 0 ? Math.hypot(this.pos.x - this.prev.x, this.pos.z - this.prev.z) / dt : 0;
    this.prev.copy(this.pos);
    // the first frame after a teleport (or the first ever) is not a sprint
    const speed = moved < 20 ? moved : 0;
    this.groundSpeed += (speed - this.groundSpeed) * (1 - Math.exp(-20 * dt));
    this.root.position.copy(this.pos);
    this.root.position.y += FIGURE_LIFT;
    this.root.rotation.y = this.facing;
    if (!this.mixer || !this.asset) return;

    const air = this.anim === "jump";
    this.airTime = air ? this.airTime + dt : 0;
    // a figure with a dance clip plays it; otherwise the dance, like the sit and the wave, is posed by hand
    const danceClip = this.actions.has("dance");
    const dance = this.anim === "dance" && danceClip ? 1 : 0;
    if (this.anim === "wave" && this.lastAnim !== "wave") this.emotes?.wave();
    // Both clients have the same seats. Use the snapped position from the
    // snapshot, even while the figure is still easing over to it.
    if (this.emotes && this.anim === "sit" && this.lastAnim !== "sit") {
      const last = this.samples.at(-1)!;
      this.emotes.seat = sitSpot?.(last.x, last.z)?.kind ?? "ground";
    }
    this.lastAnim = this.anim;
    const gs = this.groundSpeed;
    const moving = THREE.MathUtils.clamp(gs / 0.5, 0, 1);
    const runW = THREE.MathUtils.clamp((gs - GAIT.walk) / (GAIT.run - GAIT.walk), 0, 1);
    const target = TARGET;
    target.jump = air ? 1 : 0;
    target.dance = dance * (1 - target.jump);
    const ground1 = 1 - target.jump - target.dance;
    target.idle = ground1 * (1 - moving);
    target.walk = ground1 * moving * (1 - runW);
    target.run = ground1 * moving * runW;
    const blend = 1 - Math.exp(-(air ? 14 : 9) * dt);
    const w = this.weights;
    for (const [name, action] of this.actions) {
      w[name] += (target[name] - w[name]) * blend;
      action.setEffectiveWeight(w[name]);
    }
    const walk = this.actions.get("walk");
    const run = this.actions.get("run");
    if (walk && run) {
      const wd = walk.getClip().duration;
      const rd = run.getClip().duration;
      const stride = THREE.MathUtils.lerp(this.asset.walkSpeed * wd, this.asset.runSpeed * rd, runW);
      this.phase = (this.phase + (gs / stride) * dt) % 1;
      walk.time = this.phase * wd;
      run.time = this.phase * rd;
    }
    const jump = this.actions.get("jump");
    if (jump && air) {
      const d = jump.getClip().duration;
      // a stride of the run held, or the clip's own flight played over the time the walker's physics keeps a body up (~0.7 s)
      jump.time = this.asset.heldJump ? d * JUMP_POSE.heldStride : d * (JUMP_POSE.from + (JUMP_POSE.to - JUMP_POSE.from) * THREE.MathUtils.clamp(this.airTime / 0.68, 0, 1));
    }
    this.emotes?.restore();
    this.mixer.update(dt);
    if (this.emotes) {
      const off = this.emotes.update(dt, this.anim === "sit", this.anim === "dance" && !danceClip);
      this.root.position.y -= off.drop;
      if (off.forward) this.root.translateZ(off.forward);
      this.root.rotation.y += off.turn;
    }
  }

  /** What they said, over the head — drawn only if `heard` (the player is within earshot), kept either way until it lapses. */
  say(text: string, now: number, heard: boolean) {
    this.bubble = wrap(text, BUBBLE_WRAP, BUBBLE_LINES);
    this.bubbleUntil = now + BUBBLE_MS;
    this.bubbleHeard = heard;
    this.drawTag();
  }

  /**
   * The tag faces the camera at a size it keeps beyond TAG_NEAR; shown to
   * TAG_FAR, and the bubble while it lasts — but only with the player (the
   * `ear`) within earshot: walk up and it appears, walk off and it goes.
   */
  tagFor(distance: number, earDistance: number, now: number) {
    if (this.bubble && now > this.bubbleUntil) {
      this.bubble = null;
      this.drawTag();
    }
    const heard = earDistance < EARSHOT;
    if (this.bubble && heard !== this.bubbleHeard) {
      this.bubbleHeard = heard;
      this.drawTag();
    }
    const show = distance < TAG_FAR;
    this.tag.visible = show;
    if (!show) return;
    const grow = Math.max(1, distance / TAG_NEAR);
    this.tag.scale.set(1.5 * grow, 0.75 * grow, 1);
    (this.tag.material as THREE.SpriteMaterial).opacity = THREE.MathUtils.clamp((TAG_FAR - distance) / 5, 0, 1);
  }

  private drawTag() {
    const c = this.canvas;
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    // the name, in a pill at the foot of the canvas
    g.font = "600 30px system-ui, -apple-system, 'Segoe UI', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    const nameW = Math.min(g.measureText(this.name).width + 32, c.width - 4);
    const nameH = 44;
    const nameY = c.height - nameH - 4;
    g.fillStyle = "rgba(14, 16, 20, 0.62)";
    g.beginPath();
    g.roundRect((c.width - nameW) / 2, nameY, nameW, nameH, nameH / 2);
    g.fill();
    g.fillStyle = "#f4f1ea";
    g.fillText(this.name, c.width / 2, nameY + nameH / 2 + 1);
    // what they said, in a paler bubble over the name, within earshot
    if (this.bubble?.length && this.bubbleHeard) {
      g.font = "500 26px system-ui, -apple-system, 'Segoe UI', sans-serif";
      const line = 32;
      const padX = 18;
      const padY = 10;
      let w = 0;
      for (const l of this.bubble) w = Math.max(w, g.measureText(l).width);
      w = Math.min(w + padX * 2, c.width - 4);
      const h = this.bubble.length * line + padY * 2;
      const y = nameY - 10 - h;
      g.fillStyle = "rgba(244, 241, 234, 0.92)";
      g.beginPath();
      g.roundRect((c.width - w) / 2, y, w, h, 14);
      g.fill();
      g.fillStyle = "#1a1c20";
      this.bubble.forEach((l, i) => g.fillText(l, c.width / 2, y + padY + line * (i + 0.5) + 1));
    }
    this.tagTexture.needsUpdate = true;
  }

  dispose() {
    this.unlimit?.();
    this.mixer?.stopAllAction();
    this.mixer?.uncacheRoot(this.model ?? this.root);
    this.tagTexture.dispose();
    (this.tag.material as THREE.SpriteMaterial).dispose();
    // the clone's geometry and materials are the look's own, shared by every figure of it: the look frees them
    this.root.removeFromParent();
  }
}

export class Others implements System {
  readonly root = new THREE.Group();
  private readonly figures = new Map<string, Figure>();
  private readonly looks = new Map<string, Promise<LookAsset | null>>();
  private readonly assets: LookAsset[] = [];
  private readonly vehicles = new Map<string, Promise<THREE.Object3D | null>>();
  private readonly heightAt: HeightAt;
  private disposed = false;
  /** server time minus performance.now(), smoothed from the snapshots' arrival when no clock is given */
  private offset = 0;
  private offsetSet = false;
  private readonly camPos = new THREE.Vector3();
  /** the player's ear: where earshot is judged from (the walker's feet; the camera when nobody walks) */
  private readonly ear = new THREE.Vector3();
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly tags: THREE.Sprite[] = [];

  constructor(private readonly o: OthersOptions) {
    this.root.name = "others";
    this.heightAt = walkHeight(o.data);
    o.scene.add(this.root);
  }

  count(): number {
    return this.figures.size;
  }

  readonly seatedAt = (seat: SitSpot) => {
    for (const f of this.figures.values()) {
      if (f.anim === "sit" && Math.hypot(f.pos.x - seat.x, f.pos.z - seat.z) < 0.7) return true;
    }
    return false;
  };

  /** Every garage initially parks in the same bay on Skeppsbron. */
  drivingNear(p: THREE.Vector3) {
    for (const f of this.figures.values()) {
      if (f.car && f.pos.distanceToSquared(p) < 4.8 ** 2) return true;
    }
    return false;
  }

  credits() {
    const credits = new Set<string>();
    for (const f of this.figures.values()) {
      if (!f.car) continue;
      const credit = this.o.garage?.cars.find(c => c.id === f.vehicle)?.credit;
      if (credit) credits.add(credit);
    }
    return credits;
  }

  /** Share one model per car type. A delayed load must never replace a later choice. */
  private async vehicle(f: Figure, spec: CarSpec) {
    let source = this.vehicles.get(spec.id);
    if (!source) {
      source = loadCarModel(this.o.renderer, spec).then(model => {
        if (this.disposed) {
          disposeTree(model);
          return null;
        }
        const prepared = new Set<THREE.Material>();
        model.traverse(o => {
          if (!(o instanceof THREE.Mesh)) return;
          o.receiveShadow = o.castShadow = true;
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            if (!prepared.has(m)) this.o.prepare(m);
            prepared.add(m);
          }
        });
        return model;
      }).catch(() => null);
      this.vehicles.set(spec.id, source);
    }
    const model = await source;
    if (!model || this.disposed || this.figures.get(f.id) !== f || f.requested !== spec.id || f.car) return;
    f.car = model.clone();
    f.car.name = "vehicle:" + spec.id;
    f.root.add(f.car);
  }

  /** the figures, for the probes: where each is drawn now */
  list(): { id: string; name: string; look: string; x: number; y: number; z: number; facing: number; anim: Pose }[] {
    const out = [];
    for (const f of this.figures.values()) out.push({ id: f.id, name: f.name, look: f.look, x: f.pos.x, y: f.pos.y, z: f.pos.z, facing: f.facing, anim: f.anim });
    return out;
  }

  /**
   * The room as of server time `at`: a snapshot, or the roster after someone
   * joined or left. Figures are made and removed by id; `serverNow` is the
   * presence client's estimate of the server's clock, when it has one.
   */
  set(players: OtherPlayer[], at: number, serverNow?: number) {
    if (this.disposed) return;
    const now = performance.now();
    this.clock(serverNow ?? at, now);
    const seen = new Set<string>();
    for (const p of players) {
      seen.add(p.id);
      let f = this.figures.get(p.id);
      if (!f) {
        if (this.figures.size >= CAP) continue;
        const made = new Figure(p.id, p.name, p.look);
        f = made;
        this.figures.set(p.id, made);
        this.root.add(made.root);
        void this.look(p.look).then((asset) => {
          if (asset && !this.disposed && this.figures.get(p.id) === made) made.dress(asset, this.o.limitShadow);
        });
      }
      f.push({ at, vehicle: p.vehicle, x: p.x, y: p.y, z: p.z, facing: p.facing, anim: p.anim }, now);
    }
    for (const [id, f] of this.figures) {
      if (seen.has(id)) continue;
      f.dispose();
      this.figures.delete(id);
    }
  }

  /** Show what a player said over their head, for a few seconds — if they are within earshot. */
  say(id: string, text: string) {
    const f = this.figures.get(id);
    f?.say(text, performance.now(), this.ear.distanceTo(f.pos) < EARSHOT);
  }

  /**
   * Whose name tag is under the pointer, at these normalised device
   * coordinates (−1..1, y up), or null: the name itself, not the bubble over it
   * or the clear canvas round it. The nearest, where tags overlap.
   */
  pick(ndcX: number, ndcY: number): string | null {
    const tags = this.tags;
    tags.length = 0;
    for (const f of this.figures.values()) if (f.tag.visible) tags.push(f.tag);
    if (!tags.length) return null;
    this.ray.setFromCamera(this.ndc.set(ndcX, ndcY), this.o.camera);
    for (const hit of this.ray.intersectObjects(tags, false)) {
      const uv = hit.uv;
      // the name's pill sits in the bottom quarter of the tag's canvas (uv y up)
      if (uv && uv.y < 0.3 && Math.abs(uv.x - 0.5) < 0.35) return hit.object.userData.id as string;
    }
    return null;
  }

  private clock(serverTime: number, now: number) {
    const o = serverTime - now;
    if (!this.offsetSet) {
      this.offset = o;
      this.offsetSet = true;
    } else this.offset += (o - this.offset) * 0.1;
  }

  /** A frame; `ear` is where the player listens from (their feet), the camera's place without one. */
  update(dtMs: number, ear?: { readonly x: number; readonly y: number; readonly z: number }, showTags = true) {
    if (!this.figures.size) return;
    const dt = Math.min(dtMs / 1000, 1 / 20);
    const now = performance.now();
    const t = now + this.offset - DELAY_MS;
    this.camPos.setFromMatrixPosition(this.o.camera.matrixWorld);
    if (ear) this.ear.set(ear.x, ear.y, ear.z);
    else this.ear.copy(this.camPos);
    for (const f of this.figures.values()) {
      f.sample(t, now - f.heard > STALE_MS);
      if (f.requested !== f.vehicle) {
        f.requested = f.vehicle;
        f.car?.removeFromParent();
        f.car = undefined;
        const spec = this.o.garage?.cars.find(c => c.id === f.vehicle);
        if (spec) void this.vehicle(f, spec);
      }
      f.animate(dt, this.heightAt, this.o.sitSpot);
      if (showTags) f.tagFor(this.camPos.distanceTo(f.pos), this.ear.distanceTo(f.pos), now);
      else f.tag.visible = false;
    }
  }

  /** One file per look, loaded, dressed and measured once. */
  private look(name: string): Promise<LookAsset | null> {
    let p = this.looks.get(name);
    if (!p) {
      p = loadersFor(this.o.renderer).models
        .loadAsync(lookUrl(name))
        .then((gltf) => {
          if (this.disposed) return null;
          const scene = gltf.scene;
          const mats: THREE.MeshStandardMaterial[] = [];
          const { height } = dressFigure(scene, this.o.prepare, mats);
          const { byName, heldJump } = figureClips(scene, gltf.animations);
          // measured on the file itself, in a mixer of its own; the clones inherit the numbers
          const mixer = new THREE.AnimationMixer(scene);
          const actions = new Map<Clip, THREE.AnimationAction>();
          for (const [n, clip] of byName) actions.set(n, playClip(mixer, n, clip));
          const measure = measureClips(scene, mixer, actions, (v) => scene.worldToLocal(v));
          mixer.stopAllAction();
          mixer.uncacheRoot(scene);
          const asset: LookAsset = {
            scene,
            clips: byName,
            heldJump,
            measure,
            walkSpeed: measure.walk?.speed || STOCK_CLIP_SPEEDS.walk,
            runSpeed: measure.run?.speed || STOCK_CLIP_SPEEDS.run,
            height,
            mats,
          };
          this.assets.push(asset);
          console.info(`[others] ${name} ready (${height.toFixed(2)} m; walk ${asset.walkSpeed.toFixed(2)} m/s, run ${asset.runSpeed.toFixed(2)} m/s)`);
          return asset;
        })
        .catch((e) => {
          console.warn(`[others] ${name}:`, e);
          return null;
        });
      this.looks.set(name, p);
    }
    return p;
  }

  dispose() {
    this.disposed = true;
    for (const f of this.figures.values()) f.dispose();
    this.figures.clear();
    for (const a of this.assets) {
      a.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry.dispose();
      });
      for (const m of a.mats) {
        for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) t?.dispose();
        m.dispose();
      }
    }
    this.assets.length = 0;
    this.looks.clear();
    for (const pending of this.vehicles.values()) void pending.then(model => {
      if (model) disposeTree(model);
    });
    this.vehicles.clear();
    this.root.removeFromParent();
  }
}

/** scratch for the clip weights' targets */
const TARGET: Record<Clip, number> = { idle: 0, walk: 0, run: 0, jump: 0, dance: 0 };

/** Break a line at spaces into at most `lines` of about `width` characters; the last line gets an ellipsis if there was more. */
function wrap(text: string, width: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const w = word.length > width ? word.slice(0, width - 1) + "…" : word;
    if (line && line.length + 1 + w.length > width) {
      out.push(line);
      line = w;
      if (out.length === lines) break;
    } else line = line ? `${line} ${w}` : w;
  }
  if (out.length < lines && line) out.push(line);
  else if (out.length === lines && line) out[lines - 1] = out[lines - 1]!.slice(0, width - 1) + "…";
  return out;
}
