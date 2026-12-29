import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const cloth = ["#ae3b2c", "#25595c", "#d59837", "#2c446c", "#623753", "#38424d"].map(c => new THREE.Color(c));

/** One instanced draw for the eight-panel canopies, ferrules and shafts. */
export function umbrellas(count: number, prepare: (m: THREE.Material) => void) {
  const cap = new THREE.SphereGeometry(0.57, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2)
    .scale(1, 0.48, 1).translate(0, 0.68, 0).toNonIndexed();
  const shaft = new THREE.CylinderGeometry(0.013, 0.013, 1.1, 6).translate(0, 0.44, 0).toNonIndexed();
  const geom = mergeGeometries([cap, shaft]);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.58, side: THREE.DoubleSide, vertexColors: true });
  const colors = new Float32Array(geom.attributes.position!.count * 3);
  colors.fill(1, 0, cap.attributes.position!.count * 3);
  colors.fill(0.12, cap.attributes.position!.count * 3);
  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  prepare(mat);
  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.name = "umbrellas";
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.count = 0;
  const transform = new THREE.Matrix4(), scale = new THREE.Vector3();
  return {
    mesh,
    hold(at: THREE.Vector3, index: number, heading: number, clearance: number) {
      transform.makeRotationY(heading);
      // The pole rests in the right hand, tilting in towards the head.
      transform.multiply(tilt).scale(scale.set(1, Math.max(1, (clearance - at.y) / 0.67), 1)).setPosition(at);
      mesh.setMatrixAt(mesh.count, transform);
      mesh.setColorAt(mesh.count++, cloth[index % cloth.length]!);
    },
    commit() {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
    dispose() {
      mesh.dispose();
      geom.dispose();
      mat.dispose();
    },
  };
}

const tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-0.2, 0, -0.16));
