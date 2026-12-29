import * as THREE from "three";
import { SEAT_INSET, type SitSpot } from "./sit-spots";

/**
 * The emotes, posed by hand on a Mixamo rig.
 *
 * The figures ship with idle, walk, run and jump, and nothing else (Mixamo
 * wants a login for more), so a wave, a sit and a dance are built here from
 * bone rotations laid over whatever the clips are playing: the mixer poses
 * the figure, then each touched bone is turned a little further. The walker
 * (actors/walker.ts) and every other player's figure (actors/others.ts) share
 * this one rig, so what you do and what they see is the same pose.
 *
 * **Frames.** A turn is asked for about the figure's own axes — +x its left,
 * +y up, +z forward (Mixamo's figures face +z) — and carried into each bone's
 * local frame through the skeleton's bind matrices: a rotation about an axis
 * `a` in the figure's frame is a rotation about `Pᵇ⁻¹a` in the parent bone's
 * bind frame, for a parent with bind orientation `Pᵇ`. That holds exactly
 * while the parent sits in its bind orientation, and nearly so in the idle;
 * along a chain turned about one axis (a thigh and its shin, both about x)
 * it holds exactly at any bend. No bone's local axes are ever assumed.
 *
 * **Heights.** Sitting lowers the hips to the seat and dancing bounces them. Both
 * come back as offsets for the figure's root (`Offset`), never as bone
 * translations, so a rig keyed in centimetres and one in metres sit the same.
 *
 * **Order.** `restore` goes before the mixer's update and `update` after it:
 * the mixer writes every bone it animates, and whatever it leaves alone is put
 * back from the frame before, so nothing accumulates. Nothing here allocates
 * per frame (rule 2).
 */

/** the wave: up, two swings of the forearm, down */
export const WAVE_S = 1.6;
/** the sit blends in (and out) over this long */
const SIT_BLEND_S = 0.4;
/** the dance comes and goes over this long */
const DANCE_BLEND_S = 0.3;
/** the dance's bounce: this deep, this often */
const DANCE_BOUNCE = 0.06;
const DANCE_HZ = 2;

const BONES = ["Hips", "Spine", "Spine1", "Head", "LeftArm", "LeftForeArm", "RightArm", "RightForeArm", "LeftUpLeg", "LeftLeg", "RightUpLeg", "RightLeg"] as const;
type BoneName = (typeof BONES)[number];

interface Joint {
  bone: THREE.Object3D;
  /** the bone's local orientation as the mixer left it, put back before its next update */
  saved: THREE.Quaternion;
  /** the figure's axes in the parent's bind frame */
  x: THREE.Vector3;
  y: THREE.Vector3;
  z: THREE.Vector3;
}

/** The figure's root moves in metres and turns in radians. */
export interface Offset {
  drop: number;
  forward: number;
  turn: number;
}

export class Emotes {
  private readonly joints = new Map<BoneName, Joint>();
  /** seconds into the wave; past WAVE_S there is none */
  private waveT = Infinity;
  /** 0..1 raw blends, shaped with smoothstep when posed */
  private sitW = 0;
  /** Remember the surface through the whole stand-up blend. */
  seat: SitSpot["kind"] | "ground" = "ground";
  private danceW = 0;
  private danceT = 0;
  private applied = false;
  readonly offset: Offset = { drop: 0, forward: 0, turn: 0 };
  private readonly q = new THREE.Quaternion();

  constructor(model: THREE.Object3D) {
    const bones = new Map<string, THREE.Object3D>();
    let skinned: THREE.SkinnedMesh | null = null;
    model.traverse((o) => {
      if (!skinned && (o as THREE.SkinnedMesh).isSkinnedMesh) skinned = o as THREE.SkinnedMesh;
      for (const name of BONES) if (!bones.has(name) && o.name.endsWith(name)) bones.set(name, o);
    });
    for (const name of BONES) {
      const bone = bones.get(name);
      if (!bone?.parent) continue;
      const pb = bindOrientation(bone.parent, model, skinned);
      const inv = pb.invert();
      this.joints.set(name, {
        bone,
        saved: bone.quaternion.clone(),
        x: new THREE.Vector3(1, 0, 0).applyQuaternion(inv),
        y: new THREE.Vector3(0, 1, 0).applyQuaternion(inv),
        z: new THREE.Vector3(0, 0, 1).applyQuaternion(inv),
      });
    }
  }

  /** the rig has the bones an emote needs */
  get ready() {
    return this.joints.has("RightArm") && this.joints.has("LeftUpLeg");
  }

  get waving() {
    return this.waveT < WAVE_S;
  }

  get sitting() {
    return this.sitW > 0;
  }

  /** Start a wave (or start it over). */
  wave() {
    this.waveT = 0;
  }

  /** Before the mixer's update: every bone back to what the mixer last gave it. */
  restore() {
    if (!this.applied) return;
    for (const j of this.joints.values()) j.bone.quaternion.copy(j.saved);
    this.applied = false;
  }

  /**
   * After the mixer's update: blend towards what is asked for and pose the
   * bones. Returns what the root should add (`offset`), zero when nothing is
   * going on.
   */
  update(dt: number, sit: boolean, dance: boolean): Offset {
    const off = this.offset;
    off.drop = 0;
    off.forward = 0;
    off.turn = 0;
    this.sitW = THREE.MathUtils.clamp(this.sitW + (sit ? dt : -dt) / SIT_BLEND_S, 0, 1);
    this.danceW = THREE.MathUtils.clamp(this.danceW + (dance ? dt : -dt) / DANCE_BLEND_S, 0, 1);
    this.danceT = dance || this.danceW > 0 ? this.danceT + dt : 0;
    if (this.waveT < WAVE_S) this.waveT += dt;
    const waving = this.waveT < WAVE_S;
    if (!waving && this.sitW === 0 && this.danceW === 0) return off;
    for (const j of this.joints.values()) j.saved.copy(j.bone.quaternion);
    this.applied = true;

    if (this.sitW > 0) this.poseSit(THREE.MathUtils.smoothstep(this.sitW, 0, 1));
    if (this.danceW > 0) this.poseDance(THREE.MathUtils.smoothstep(this.danceW, 0, 1), this.danceT);
    if (waving) this.poseWave(this.waveT);
    return off;
  }

  /**
   * On a bench the hips settle back from the standing capsule. On the quay
   * they slide towards the water so the legs hang clear. On level ground
   * the knees come up to leave the heels on the paving.
   */
  private poseSit(w: number) {
    this.offset.drop = (this.seat === "bench" ? 0.43 : 0.85) * w;
    const direction = this.seat === "bench" ? -1 : this.seat === "quay" ? 1 : 0;
    this.offset.forward = direction * (SEAT_INSET - 0.07) * w;
    const thigh = this.seat === "ground" ? 2.08 : Math.PI / 2;
    const knee = this.seat === "ground" ? 1.08 : Math.PI / 2;
    this.turn("LeftUpLeg", "x", -thigh * w);
    this.turn("RightUpLeg", "x", -thigh * w);
    this.turn("LeftLeg", "x", knee * w);
    this.turn("RightLeg", "x", knee * w);
    // knees a little apart
    this.turn("LeftUpLeg", "z", 0.08 * w);
    this.turn("RightUpLeg", "z", -0.08 * w);
    this.turn("Spine", "x", -0.08 * w);
    this.turn("Spine1", "x", 0.05 * w);
    this.turn("LeftArm", "x", -0.45 * w);
    this.turn("RightArm", "x", -0.45 * w);
    this.turn("LeftArm", "z", 0.12 * w);
    this.turn("RightArm", "z", -0.12 * w);
    this.turn("LeftForeArm", "x", -0.5 * w);
    this.turn("RightForeArm", "x", -0.5 * w);
  }

  /**
   * The dance: a bob — the knees give and the hips drop 6 cm twice a second,
   * the arms swing against each other at the elbows, the body turns a little
   * from side to side and the head nods with it. Good enough until a clip
   * arrives.
   */
  private poseDance(w: number, t: number) {
    const p = 2 * Math.PI * DANCE_HZ * t;
    // 0..1, down and up again DANCE_HZ times a second
    const k = (1 - Math.cos(p)) / 2;
    const swing = Math.sin(p / 2);
    const sway = Math.sin(p / 4);
    this.offset.drop += DANCE_BOUNCE * k * w;
    this.offset.turn += 0.25 * sway * w;
    // the knees take the drop: a thigh forward by θ and a shin back by 2θ lowers the hips by about ℓθ²
    const knee = 0.36 * k * w;
    this.turn("LeftUpLeg", "x", -knee);
    this.turn("RightUpLeg", "x", -knee);
    this.turn("LeftLeg", "x", 2 * knee);
    this.turn("RightLeg", "x", 2 * knee);
    this.turn("Spine", "y", 0.15 * swing * w);
    this.turn("Spine1", "x", 0.06 * k * w);
    this.turn("Head", "x", 0.12 * k * w);
    // elbows bent and out, the upper arms swinging forward and back against each other
    this.turn("LeftArm", "x", (-0.5 - 0.55 * swing) * w);
    this.turn("RightArm", "x", (-0.5 + 0.55 * swing) * w);
    this.turn("LeftArm", "z", 0.45 * w);
    this.turn("RightArm", "z", -0.45 * w);
    this.turn("LeftForeArm", "x", -1.3 * w);
    this.turn("RightForeArm", "x", -1.3 * w);
  }

  /**
   * The wave: the right arm comes up in the first quarter second, the forearm
   * swings twice towards the head and back over the next second and a bit, and
   * the arm comes down again over the last third. Laid over anything: standing,
   * walking, even sitting.
   */
  private poseWave(t: number) {
    const r = THREE.MathUtils.smoothstep(t, 0, 0.25) * (1 - THREE.MathUtils.smoothstep(t, 1.25, WAVE_S));
    if (r <= 0) return;
    // two full swings between the raise and the drop
    const swing = Math.sin((2 * Math.PI * 2 * THREE.MathUtils.clamp(t - 0.2, 0, 1.15)) / 1.15);
    // the right arm hangs at the figure's right (−x); a negative turn about z brings it up through the side
    this.turn("RightArm", "z", -2.45 * r);
    this.turn("RightArm", "x", -0.25 * r);
    this.turn("RightForeArm", "z", -(0.65 + 0.5 * swing) * r);
  }

  /** Applied to the crowd's extra walk and idle frames while baking. */
  holdUmbrella() {
    for (const j of this.joints.values()) j.saved.copy(j.bone.quaternion);
    this.applied = true;
    this.turn("RightArm", "x", -0.38);
    this.turn("RightForeArm", "x", -1.6);
  }

  /** Turn a bone by `angle` about one of the figure's axes, on top of what the mixer gave it. */
  private turn(name: BoneName, axis: "x" | "y" | "z", angle: number) {
    const j = this.joints.get(name);
    if (!j || angle === 0) return;
    j.bone.quaternion.premultiply(this.q.setFromAxisAngle(j[axis], angle));
  }
}

const M = new THREE.Matrix4();
const P = new THREE.Vector3();
const S = new THREE.Vector3();

/**
 * A node's orientation in the figure's frame at bind time: for a bone in the
 * skin, from the skeleton's inverse bind matrix; for anything else (the
 * armature node over the hips), its own chain of transforms up to the model.
 */
function bindOrientation(node: THREE.Object3D, model: THREE.Object3D, skinned: THREE.SkinnedMesh | null): THREE.Quaternion {
  const q = new THREE.Quaternion();
  const i = skinned ? skinned.skeleton.bones.indexOf(node as THREE.Bone) : -1;
  if (i >= 0) {
    // the inverse bind matrix takes the figure's frame (the skin's bind matrix has already been applied) into the bone's
    M.copy(skinned!.skeleton.boneInverses[i]!).invert();
    M.decompose(P, q, S);
    return q;
  }
  for (let n: THREE.Object3D | null = node; n && n !== model; n = n.parent) q.premultiply(n.quaternion);
  return q;
}
