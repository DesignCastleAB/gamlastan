import * as THREE from "three";
import type { Car } from "../actors/car";
import type { Walker } from "../actors/walker";

/** Soft occlusion under the player and car, including in the shade and at night.
 * The paving shades itself at its actual height, so the effect follows steps,
 * kerbs and sloping roads without another mesh or render pass. */
const contacts = {
  uWalker: { value: new THREE.Vector3() },
  uLeftFoot: { value: new THREE.Vector3() },
  uRightFoot: { value: new THREE.Vector3() },
  uCar: { value: new THREE.Vector3() },
  uCarShape: { value: new THREE.Vector4() },
};
const forward = new THREE.Vector3();

export function updateContacts(walker: Walker, car: Car | null) {
  if (walker.root.visible) {
    const { x, y, z } = walker.feet;
    contacts.uWalker.value.set(x, y, z);
    walker.footPositions(contacts.uLeftFoot.value, contacts.uRightFoot.value);
  } else contacts.uWalker.value.y = -1000;

  if (car?.loaded) {
    const { x, z } = car.halfExtents;
    forward.set(0, 0, 1).applyQuaternion(car.root.quaternion);
    contacts.uCar.value.copy(car.position);
    contacts.uCarShape.value.set(forward.x, forward.z, x, z);
  } else contacts.uCar.value.y = -1000;
}

const CONTACTS = /* glsl */ `
uniform vec3 uWalker, uLeftFoot, uRightFoot, uCar;
uniform vec4 uCarShape;
float contactShade(vec3 p) {
  float light = 1.0;
  vec3 d = p - uWalker;
  if (dot(d, d) < 2.0) {
    vec3 a = p - uLeftFoot, b = p - uRightFoot;
    float foot = min(dot(a, a), dot(b, b));
    light -= 0.38 * exp2(-5.0 * dot(d, d)) + 0.56 * exp2(-34.0 * foot);
  }
  d = p - uCar;
  if (dot(d, d) < 16.0 && d.y < 0.0) {
    vec2 f = uCarShape.xy;
    vec2 local = vec2(dot(d.xz, vec2(f.y, -f.x)), dot(d.xz, f));
    vec2 edge = abs(local) - uCarShape.zw + 0.4;
    float dist = length(max(edge, 0.0)) + min(max(edge.x, edge.y), 0.0);
    light *= 1.0 - 0.8 * (1.0 - smoothstep(0.0, 0.95, dist)) * (1.0 - smoothstep(0.85, 1.6, -d.y));
  }
  return light;
}
`;

/** Applied after weathered(), which supplies world position and surface normal. */
export function contactShadows(m: THREE.MeshStandardMaterial) {
  const own = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    own.call(m, shader, renderer);
    Object.assign(shader.uniforms, contacts);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${CONTACTS}`)
      .replace("#include <opaque_fragment>", "if (vWxN.y > 0.5) outgoingLight *= contactShade(vWxPos);\n#include <opaque_fragment>");
  };
}
