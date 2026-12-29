import * as THREE from "three";
import { loadersFor } from "../core/loaders";
import { carScene, CAR_FLOOR, type Shape } from "./car-model";
import type { CarSpec } from "./garage";

/** The car's model in the engine's frame: metres, facing +z, its wheels' bottoms at CAR_FLOOR, mid-car over the origin. */
export async function loadCarModel(renderer: THREE.WebGLRenderer, spec: CarSpec): Promise<THREE.Object3D> {
  if (spec.model.startsWith("builtin:")) return carScene(spec.model.slice(8) as Shape, spec.paint ?? "#8b9095");
  const gltf = await loadersFor(renderer).models.loadAsync(spec.model);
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
    if (!box.isEmpty()) root.position.set(-(all.min.x + all.max.x) / 2, CAR_FLOOR - box.min.y, -(all.min.z + all.max.z) / 2);
  }
  return root;
}

export function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const m = mesh.material as THREE.MeshStandardMaterial;
    for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) t?.dispose();
    m.dispose();
  });
}
