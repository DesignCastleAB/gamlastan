import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { MATERIAL_NAMES, type MaterialName } from "../materials/library";

/**
 * Generated art, loaded as geometry sorted by library material.
 *
 * The engine never draws a loaded glTF scene as it is: every piece is placed
 * into a batch (core/batch.ts) and merged with its neighbours, so what matters
 * about an asset is its geometry per material, not its node graph. This turns
 * each file into exactly that, in plain float attributes with every node
 * transform (and meshopt's dequantisation scale) baked in.
 *
 * Assets come from public/engine; `name` is the
 * file name without `.glb`, and levels of detail are `<name>.lod1` and so on.
 */
export interface Part {
  material: MaterialName;
  geometry: THREE.BufferGeometry;
}

export interface Asset {
  /** geometry of the whole asset except named moving nodes, by material */
  parts: Part[];
  /** nodes the engine moves on their own (a windmill's `sails`), each with its own parts and rest transform */
  nodes: Map<string, { parts: Part[]; matrix: THREE.Matrix4 }>;
  /** attachment points (`mount.<name>` empties), in the asset's space */
  mounts: Map<string, THREE.Vector3>;
}

const KNOWN = new Set<string>(MATERIAL_NAMES);
/** Nodes whose name starts with one of these are kept apart instead of merged into the body. */
const MOVING = ["sails", "crown", "sail"];

/** A plain, non-indexed-agnostic copy with only float position and normal, transformed by `m`. */
function toFloat(src: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const pos = src.getAttribute("position");
  const nor = src.getAttribute("normal");
  const out = new THREE.BufferGeometry();
  const p = new Float32Array(pos.count * 3);
  const n = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(m);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    p[i * 3] = v.x;
    p[i * 3 + 1] = v.y;
    p[i * 3 + 2] = v.z;
    if (nor) {
      v.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
      n[i * 3] = v.x;
      n[i * 3 + 1] = v.y;
      n[i * 3 + 2] = v.z;
    }
  }
  out.setAttribute("position", new THREE.BufferAttribute(p, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(n, 3));
  if (src.index) out.setIndex(Array.from(src.index.array));
  if (!nor) out.computeVertexNormals();
  return out;
}

export class AssetLibrary {
  private readonly loader: GLTFLoader;
  private readonly cache = new Map<string, Promise<Asset>>();

  constructor(renderer: THREE.WebGLRenderer, private readonly base = "/engine/") {
    const ktx2 = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(renderer);
    this.loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  }

  load(name: string): Promise<Asset> {
    let p = this.cache.get(name);
    if (!p) {
      p = this.loader.loadAsync(`${this.base}${name}.glb`).then((gltf) => this.sort(name, gltf.scene));
      this.cache.set(name, p);
    }
    return p;
  }

  private sort(name: string, root: THREE.Object3D): Asset {
    root.updateMatrixWorld(true);
    const asset: Asset = { parts: [], nodes: new Map(), mounts: new Map() };
    root.traverse((o) => {
      // GLTFLoader strips dots from node names: Blender's `mount.lantern` arrives as `mountlantern`
      if (o.name.startsWith("mount")) asset.mounts.set(o.name.replace(/^mount\.?/, ""), new THREE.Vector3().setFromMatrixPosition(o.matrixWorld));
    });
    const collect = (node: THREE.Object3D, into: Part[], relativeTo: THREE.Matrix4 | null) => {
      node.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material;
        const matName = mat.name.replace(/\.\d+$/, "");
        if (!KNOWN.has(matName)) {
          console.warn(`[assets] ${name}: material "${mat.name}" is not in the library; skipped`);
          return;
        }
        const m = relativeTo ? relativeTo.clone().invert().multiply(mesh.matrixWorld) : mesh.matrixWorld;
        into.push({ material: matName as MaterialName, geometry: toFloat(mesh.geometry, m) });
      });
    };
    const moving: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (o !== root && MOVING.some((k) => o.name.startsWith(k)) && !moving.some((m) => isInside(o, m))) moving.push(o);
    });
    for (const node of moving) {
      const parts: Part[] = [];
      collect(node, parts, node.matrixWorld);
      asset.nodes.set(MOVING.find((k) => node.name.startsWith(k))!, { parts, matrix: node.matrixWorld.clone() });
      node.removeFromParent();
    }
    collect(root, asset.parts, null);
    return asset;
  }
}

function isInside(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p = o.parent; p; p = p.parent) if (p === ancestor) return true;
  return false;
}
