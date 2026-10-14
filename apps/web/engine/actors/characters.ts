import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { LOOKS } from "./looks";

/**
 * The street crowd's characters (actors/city-people.ts drives them).
 *
 * The registry below is the whole of what a passer-by can look like: the
 * same Mixamo figures a player can choose (actors/looks.ts), each picked by a
 * hash so a passer-by keeps its face. Adding a character is a GLB in
 * `public/engine/` and a line in looks.ts.
 *
 * **How a hundred of them stay at 60 fps.** A skinned mesh per person is a
 * mixer, a skeleton update and a draw call per part, per person, per frame.
 * Instead each character's clips are *baked*: once, at load, the clip is
 * played through at 30 frames a second and every bone's final matrix written
 * into a float texture, a row per frame. Every person of that character is
 * then one instance of one InstancedMesh per part, and the vertex shader
 * skins it by reading its two nearest frames from the texture and blending
 * them. The CPU's whole per-person cost is a matrix and four numbers; a crowd
 * of any size is one draw call per character part (and its shadow).
 */
export interface CharacterEntry {
  name: string;
  url: string;
}

/** The crowd's looks, in the order a passer-by's hash picks from. */
export const CHARACTERS: CharacterEntry[] = Object.entries(LOOKS).map(([name, url]) => ({ name, url }));

/** the Mixamo walk, played at 1×, covers this many metres a second (actors/walker.ts CLIP_WALK_SPEED) */
const CLIP_WALK_SPEED = 1.55;
const BAKE_FPS = 30;
/** a long clip (the idle) is baked at a lower rate, so no clip takes more than this many rows */
const MAX_ROWS = 90;
/** instances per character */
const CAPACITY = 64;

interface Baked {
  rows: number;
  offset: number;
  duration: number;
}

interface Look {
  name: string;
  meshes: THREE.InstancedMesh[];
  /** per instance: x row A, y row B, z blend, w dim — shared by every part of the character */
  bake: THREE.InstancedBufferAttribute;
  matrices: THREE.InstancedBufferAttribute;
  clips: { idle: Baked; walk: Baked; sit: Baked | null };
  count: number;
}

const SKIN_HEAD = /* glsl */ `
uniform highp sampler2D uBake;
attribute vec4 iBake;
varying float vBakeDim;
mat4 bakeBone(float row, float i) {
  ivec2 at = ivec2(int(i) * 4, int(row));
  return mat4(texelFetch(uBake, at, 0), texelFetch(uBake, at + ivec2(1, 0), 0), texelFetch(uBake, at + ivec2(2, 0), 0), texelFetch(uBake, at + ivec2(3, 0), 0));
}
mat4 bakeFrame(float row) {
  return skinWeight.x * bakeBone(row, skinIndex.x) + skinWeight.y * bakeBone(row, skinIndex.y)
       + skinWeight.z * bakeBone(row, skinIndex.z) + skinWeight.w * bakeBone(row, skinIndex.w);
}
mat4 bakeSkin() {
  return bakeFrame(iBake.x) * (1.0 - iBake.z) + bakeFrame(iBake.y) * iBake.z;
}
`;

/** Skin in the vertex shader from the baked texture; dim in the fragment. */
function bakeShader(m: THREE.Material, uniforms: { uBake: { value: THREE.Texture } }, depth: boolean) {
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uBake = uniforms.uBake;
    shader.vertexShader = shader.vertexShader
      // the attributes three declares only for a SkinnedMesh
      .replace("#include <common>", `#include <common>\nattribute vec4 skinIndex;\nattribute vec4 skinWeight;\n${SKIN_HEAD}`)
      .replace("#include <begin_vertex>", "mat4 bakeM = bakeSkin();\nvec3 transformed = (bakeM * vec4(position, 1.0)).xyz;\nvBakeDim = iBake.w;");
    if (!depth) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <beginnormal_vertex>",
        "vec3 objectNormal = normalize(mat3(bakeSkin()) * vec3(normal));\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif",
      );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vBakeDim;")
        // a person far from the camera, or one standing idle a long while, can be dimmed a little
        .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.55 * vBakeDim;");
    } else shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vBakeDim;");
  };
  m.customProgramCacheKey = () => (depth ? "baked-skin-depth" : "baked-skin");
}

export class Characters {
  readonly root = new THREE.Group();
  ready = false;
  private looks: Look[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private disposed = false;
  private readonly textures: THREE.Texture[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly prepare: (m: THREE.Material) => void = () => {},
  ) {
    this.root.name = "characters";
  }

  /** Load and bake every character; the crowd draws nothing until it resolves. */
  async load(): Promise<void> {
    const ktx2 = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(this.renderer);
    const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
    const t0 = performance.now();
    const loaded = await Promise.all(CHARACTERS.map((c) => loader.loadAsync(c.url).then((g) => ({ c, g })).catch((e) => (console.warn(`[characters] ${c.name}:`, e), null))));
    ktx2.dispose();
    if (this.disposed) return;
    for (const l of loaded) if (l) this.looks.push(this.bake(l.c, l.g.scene, l.g.animations));
    this.ready = this.looks.length > 0;
    console.info(`[characters] ${this.looks.length} baked in ${(performance.now() - t0).toFixed(0)} ms`);
  }

  /** Play each clip through once and keep every bone's matrix, a row per frame. */
  private bake(entry: CharacterEntry, scene: THREE.Object3D, clips: THREE.AnimationClip[]): Look {
    scene.updateMatrixWorld(true);
    const skinned: THREE.SkinnedMesh[] = [];
    scene.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
    });
    const hips = scene.getObjectByName(scene.getObjectsByProperty("type", "Bone").find((b) => /Hips$/.test(b.name))?.name ?? "");
    const byName = new Map(clips.map((c) => [c.name, c]));
    const order = ["idle", "walk", "sit"].filter((n) => byName.has(n));
    if (hips) for (const n of order) fixHips(byName.get(n)!, hips.position);

    // the rows each clip takes
    const baked: Record<string, Baked> = {};
    let rows = 0;
    for (const n of order) {
      const clip = byName.get(n)!;
      const r = Math.max(2, Math.min(MAX_ROWS, Math.round(clip.duration * BAKE_FPS)));
      baked[n] = { rows: r, offset: rows, duration: clip.duration };
      rows += r;
    }
    const mixer = new THREE.AnimationMixer(scene);
    // one texture per part: its bind matrices are its own
    const data = skinned.map((s) => new Float32Array(s.skeleton.bones.length * 16 * rows));
    const bm = new THREE.Matrix4();
    const toWorld = new THREE.Matrix4();
    for (const n of order) {
      const clip = byName.get(n)!;
      const b = baked[n]!;
      mixer.stopAllAction();
      mixer.clipAction(clip).reset().play();
      for (let f = 0; f < b.rows; f++) {
        mixer.setTime((f / b.rows) * clip.duration);
        scene.updateMatrixWorld(true);
        skinned.forEach((s, k) => {
          s.skeleton.update();
          // what three's skinning makes of a vertex, with the mesh's own placement folded in
          toWorld.copy(s.matrixWorld).multiply(s.bindMatrixInverse);
          const bones = s.skeleton.bones.length;
          for (let i = 0; i < bones; i++) {
            bm.fromArray(s.skeleton.boneMatrices!, i * 16);
            bm.premultiply(toWorld).multiply(s.bindMatrix);
            bm.toArray(data[k]!, ((b.offset + f) * bones + i) * 16);
          }
        });
      }
    }
    mixer.stopAllAction();

    const matrices = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 16), 16);
    matrices.setUsage(THREE.DynamicDrawUsage);
    const bake = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    bake.setUsage(THREE.DynamicDrawUsage);
    const meshes = skinned.map((s, k) => {
      const bones = s.skeleton.bones.length;
      const tex = new THREE.DataTexture(data[k]!, bones * 4, rows, THREE.RGBAFormat, THREE.FloatType);
      tex.needsUpdate = true;
      this.textures.push(tex);
      const uniforms = { uBake: { value: tex as THREE.Texture } };
      const g = s.geometry.clone();
      g.setAttribute("iBake", bake);
      const src = s.material as THREE.MeshStandardMaterial;
      const mat = src.clone();
      // Mixamo exports everything blended, double-sided and half metal: people are cloth and skin, drawn opaque
      mat.transparent = false;
      mat.depthWrite = true;
      mat.metalness = 0;
      mat.metalnessMap = null;
      if (/hair|lash/i.test(mat.name + s.name)) {
        mat.alphaTest = 0.5;
        mat.side = THREE.DoubleSide;
      } else mat.side = THREE.FrontSide;
      bakeShader(mat, uniforms, false);
      this.prepare(mat);
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      bakeShader(depth, uniforms, true);
      this.materials.push(mat, depth);
      const mesh = new THREE.InstancedMesh(g, mat, CAPACITY);
      mesh.instanceMatrix = matrices;
      mesh.customDepthMaterial = depth;
      mesh.count = 0;
      mesh.frustumCulled = false;
      // the eyes and lashes throw no shadow anyone could see
      const tris = (g.index ? g.index.count : g.getAttribute("position").count) / 3;
      mesh.castShadow = tris > 1500 && !/eye/i.test(s.name);
      mesh.receiveShadow = true;
      mesh.name = `character-${entry.name}-${s.name}`;
      this.root.add(mesh);
      return mesh;
    });
    return { name: entry.name, meshes, bake, matrices, clips: { idle: baked.idle ?? baked.walk!, walk: baked.walk ?? baked.idle!, sit: baked.sit ?? null }, count: 0 };
  }

  /** how many characters there are to pick from (0 until loaded) */
  get count() {
    return this.looks.length;
  }

  begin() {
    for (const l of this.looks) l.count = 0;
  }

  /**
   * One person this frame: character `look` (any number; it wraps), standing
   * at `at` facing `heading`, walking or not; `t` its clip time (metres walked
   * while walking, seconds otherwise), `dim` 0..1. False when that character
   * is full: the person is not drawn.
   */
  put(look: number, at: THREE.Vector3, heading: number, scale: number, walking: boolean, t: number, dim: number): boolean {
    const l = this.looks[look % this.looks.length];
    if (!l || l.count >= CAPACITY) return false;
    const i = l.count++;
    const clip = walking ? l.clips.walk : dim > 0.5 && l.clips.sit ? l.clips.sit : l.clips.idle;
    const secs = walking ? t / CLIP_WALK_SPEED : t;
    const f = ((secs / clip.duration) % 1) * clip.rows;
    const r0 = Math.floor(f);
    l.bake.setXYZW(i, clip.offset + r0, clip.offset + ((r0 + 1) % clip.rows), f - r0, dim);
    this.q.setFromAxisAngle(this.up, heading);
    this.m.compose(at, this.q, this.s.set(scale, scale, scale));
    this.m.toArray(l.matrices.array, i * 16);
    return true;
  }

  commit() {
    for (const l of this.looks) {
      for (const m of l.meshes) m.count = l.count;
      l.matrices.needsUpdate = true;
      l.bake.needsUpdate = true;
    }
  }

  /** how many are drawn as characters this frame, by character */
  counts(): Record<string, number> {
    return Object.fromEntries(this.looks.map((l) => [l.name, l.count]));
  }

  dispose() {
    this.disposed = true;
    for (const l of this.looks) for (const m of l.meshes) m.geometry.dispose();
    for (const t of this.textures) t.dispose();
    for (const m of this.materials) m.dispose();
  }
}

/**
 * Mixamo's hips track, into the rig's units: the clips carry the hips'
 * movement in centimetres about zero, the rig stands them in metres at their
 * rest height (the same fix as actors/walker.ts makes for the walker).
 */
const FIXED = new WeakSet<THREE.KeyframeTrack>();

function fixHips(clip: THREE.AnimationClip, rest: THREE.Vector3) {
  const track = clip.tracks.find((t) => t.name.endsWith("Hips.position"));
  if (!track || FIXED.has(track)) return;
  FIXED.add(track);
  const v = track.values;
  const restAt = [rest.x, rest.y, rest.z];
  for (let axis = 0; axis < 3; axis++) {
    let pinned = true;
    for (let i = axis; i < v.length; i += 3) if (Math.abs(v[i]! - restAt[axis]!) > 1e-4) pinned = false;
    if (pinned) continue;
    for (let i = axis; i < v.length; i += 3) v[i] = restAt[axis]! + v[i]! / 100;
  }
}
