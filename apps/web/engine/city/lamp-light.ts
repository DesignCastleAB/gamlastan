import * as THREE from "three";
import { world } from "../render/uniforms";

/**
 * The street lights' light on the town (city/lanterns.ts), for no draw calls
 * and no THREE lights.
 *
 * A thousand real point lights would sink any frame, and a thousand
 * transparent pools laid over the setts would paint the same flat glow on
 * granite, plaster and water alike. Instead the lights are baked, once, into
 * two maps of the town seen from above: per texel, where the nearby lights
 * hang on average (an offset and a height — `uLampMap`) and how much light of
 * what colour they give (`uLampTint`). Every city surface reads them at its
 * own world position and lights itself through three.js's own `RE_Direct`,
 * as if one light hung at that offset — so the pool on the cobbles takes the
 * setts' colour and their wet gloss, the wall under a lantern gets its bright
 * scallop, a wall turned away stays dark, and a roof above sees nothing. All
 * of it scaled by `uLamp` (render/uniforms.ts), so by day it is not there.
 *
 * Each light carries its own height, reach, strength and colour (`LightSpec`):
 * an alley lantern at 4.6 m throws a small soft pool; a catenary lamp over the
 * middle of Skeppsbron or a road pole on Centralbron a wide one. The falloff
 * scales with the light's height, so a taller light spreads its pool further
 * for the same brightness under it.
 */

/** The furthest any light reaches, metres: the offsets are stored over ±this. */
const MAX_REACH = 22;
/** Heights are stored over 0..this, metres over the water: the town's ground rises some fifteen metres (city/terrain.ts), its lamps ten more. */
const MAX_HEIGHT = 32;
/** The brightest sum of light a texel stores (square-root encoded, for precision in the dim edges). */
const MAX_LIGHT = 4;

/** One light as the map sees it. */
export interface LightSpec {
  x: number;
  z: number;
  /** metres over the water, where the light hangs */
  h: number;
  /** metres: nothing beyond it */
  reach: number;
  /** strength under the light, relative to an alley lantern's 1 */
  power: number;
  color: THREE.Color;
}

/** The shared uniforms: every city material references these, the lanterns fill the maps once built. */
export const lampLight = {
  uLampMap: { value: blank(128) as THREE.Texture },
  uLampTint: { value: blank(0) as THREE.Texture },
  /** the maps' footprint: min x, min z, 1 / width, 1 / depth (metres) */
  uLampBox: { value: new THREE.Vector4(0, 0, 1, 1) },
  /** the town's ground, which the stored heights stand on */
  uLampGround: { value: 0 },
  /** radiant strength; tuned against the night's exposure (render/sky.ts) so a pool reads warm, not white */
  uLampPower: { value: 6 },
};

function blank(v: number) {
  const t = new THREE.DataTexture(new Uint8Array([v, v, 0, 0]), 1, 1);
  t.needsUpdate = true;
  return t;
}

const PARS_VERTEX = /* glsl */ `
varying vec3 vLampPos;
`;

const PARS_FRAGMENT = /* glsl */ `
varying vec3 vLampPos;
uniform sampler2D uLampMap;
uniform sampler2D uLampTint;
uniform vec4 uLampBox;
uniform float uLampGround;
uniform float uLampPower;
uniform float uLamp;
`;

/**
 * Light the fragment from the maps: the light's colour and strength (tint,
 * squared back from its encoding), the offset to it (r, g) and its height
 * (b), made into one incident light whose falloff on the full 3D distance is
 * set by that height. Before `lights_fragment_end`, so it lands with the sun's
 * and the sky's light and the post chain treats it the same.
 */
const LIGHT_FRAGMENT = /* glsl */ `
if (uLamp > 0.01) {
  vec2 luv = (vLampPos.xz - uLampBox.xy) * uLampBox.zw;
  vec3 lt = texture2D(uLampTint, luv).rgb;
  vec3 irr = lt * lt * ${MAX_LIGHT.toFixed(1)};
  if (max(irr.r, max(irr.g, irr.b)) > 0.002) {
    vec3 lm = texture2D(uLampMap, luv).rgb;
    float hr = lm.b * ${MAX_HEIGHT.toFixed(1)};
    vec3 off = vec3((lm.r - 0.5) * ${(2 * MAX_REACH).toFixed(1)}, uLampGround + hr - vLampPos.y, (lm.g - 0.5) * ${(2 * MAX_REACH).toFixed(1)});
    IncidentLight lampL;
    lampL.direction = normalize((viewMatrix * vec4(off, 0.0)).xyz);
    // a pool the width of the lane: the falloff eases with the square of the light's height
    lampL.color = irr * (uLamp * uLampPower / (1.0 + dot(off, off) / (0.45 * hr * hr + 0.5)));
    lampL.visible = true;
    RE_Direct(lampL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  }
}
`;

/**
 * Make a city material lit by the street lights, keeping whatever shader hook
 * it already has (the window grid, the shopfronts). Call before `prepare` —
 * the cascades wrap this in turn.
 */
export function lampLit(m: THREE.Material) {
  const own = m.onBeforeCompile;
  const ownKey = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (shader, renderer) => {
    own.call(m, shader, renderer);
    Object.assign(shader.uniforms, lampLight, { uLamp: world.uLamp });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${PARS_VERTEX}`)
      .replace("#include <project_vertex>", /* glsl */ `#include <project_vertex>
        #ifdef USE_INSTANCING
          vLampPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vLampPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`);
    // uLamp may already be declared by the material's own hook
    const pars = shader.fragmentShader.includes("uniform float uLamp;") ? PARS_FRAGMENT.replace("uniform float uLamp;\n", "") : PARS_FRAGMENT;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${pars}`)
      .replace("#include <lights_fragment_end>", `${LIGHT_FRAGMENT}\n#include <lights_fragment_end>`);
  };
  m.customProgramCacheKey = () => `${ownKey()}-lamplit`;
}

/**
 * The maps of light, drawn from the lights: every texel within a light's reach
 * gathers a smooth weight for it — its colour and strength into the tint, the
 * offset towards it and its height, weighted by strength, into the map. Half
 * a metre a texel or finer, over the whole old town.
 *
 * Where lights overlap — a square's ring of posts with the lanterns of every
 * lane that opens on it — their light does not add up in full: the brightest
 * counts whole and the rest a third, or a square would be floodlit while the
 * lanes a lantern apart stay dim.
 */
export function bakeLampMap(lights: LightSpec[], ground = 0) {
  if (!lights.length) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const l of lights) {
    minX = Math.min(minX, l.x - l.reach);
    maxX = Math.max(maxX, l.x + l.reach);
    minZ = Math.min(minZ, l.z - l.reach);
    maxZ = Math.max(maxZ, l.z + l.reach);
  }
  minX -= 1;
  minZ -= 1;
  maxX += 1;
  maxZ += 1;
  const texel = Math.max(0.5, Math.max(maxX - minX, maxZ - minZ) / 2048);
  const W = Math.ceil((maxX - minX) / texel);
  const H = Math.ceil((maxZ - minZ) / texel);
  const wsum = new Float32Array(W * H);
  const wmax = new Float32Array(W * H);
  const ox = new Float32Array(W * H);
  const oz = new Float32Array(W * H);
  const oh = new Float32Array(W * H);
  const rgb = new Float32Array(W * H * 3);
  for (const l of lights) {
    const reach = Math.min(l.reach, MAX_REACH);
    const r = Math.ceil(reach / texel);
    const cx = (l.x - minX) / texel;
    const cz = (l.z - minZ) / texel;
    for (let j = Math.max(0, Math.floor(cz - r)); j <= Math.min(H - 1, Math.ceil(cz + r)); j++)
      for (let i = Math.max(0, Math.floor(cx - r)); i <= Math.min(W - 1, Math.ceil(cx + r)); i++) {
        const dx = l.x - (minX + (i + 0.5) * texel);
        const dz = l.z - (minZ + (j + 0.5) * texel);
        const dist = Math.hypot(dx, dz);
        const d = dist / reach;
        if (d >= 1) continue;
        // a pool, not a flood: a lamp's light on the ground falls with the cube of the cosine — a third of
        // what is under it at one height out, a tenth at two — and the edge of the reach is eased to nothing
        const hh = l.h * l.h;
        const w = (1 - d * d) * (1 - d * d) * Math.pow(1 + (dist * dist) / hh, -1.5) * l.power;
        const k = j * W + i;
        wsum[k] = wsum[k]! + w;
        wmax[k] = Math.max(wmax[k]!, w);
        ox[k] = ox[k]! + dx * w;
        oz[k] = oz[k]! + dz * w;
        oh[k] = oh[k]! + l.h * w;
        rgb[k * 3] = rgb[k * 3]! + l.color.r * w;
        rgb[k * 3 + 1] = rgb[k * 3 + 1]! + l.color.g * w;
        rgb[k * 3 + 2] = rgb[k * 3 + 2]! + l.color.b * w;
      }
  }
  const map = new Uint8Array(W * H * 4);
  const tint = new Uint8Array(W * H * 4);
  const byte = (v: number) => Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
  for (let k = 0; k < W * H; k++) {
    const w = wsum[k]!;
    if (w <= 0) {
      map[k * 4] = map[k * 4 + 1] = 128;
      continue;
    }
    map[k * 4] = byte(ox[k]! / w / (2 * MAX_REACH) + 0.5);
    map[k * 4 + 1] = byte(oz[k]! / w / (2 * MAX_REACH) + 0.5);
    map[k * 4 + 2] = byte(oh[k]! / w / MAX_HEIGHT);
    map[k * 4 + 3] = 255;
    // the overlap saturates: the strongest light whole, what the others add at a third
    const overlap = (wmax[k]! + 0.35 * (w - wmax[k]!)) / w;
    for (let c = 0; c < 3; c++) tint[k * 4 + c] = byte(Math.sqrt((rgb[k * 3 + c]! * overlap) / MAX_LIGHT));
    tint[k * 4 + 3] = 255;
  }
  const texture = (px: Uint8Array) => {
    const t = new THREE.DataTexture(px, W, H, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  lampLight.uLampMap.value.dispose();
  lampLight.uLampTint.value.dispose();
  lampLight.uLampMap.value = texture(map);
  lampLight.uLampTint.value = texture(tint);
  lampLight.uLampBox.value.set(minX, minZ, 1 / (W * texel), 1 / (H * texel));
  lampLight.uLampGround.value = ground;
}
