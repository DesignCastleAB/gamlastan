import * as THREE from "three";
import type { MaterialName } from "./library";
import { world } from "../render/uniforms";

/**
 * Surface detail for the library materials, computed in the shader.
 *
 * Plaster that mottles and darkens at the plinth, brick in running bond,
 * granite setts, limestone ashlar, tile courses, standing seams and timber
 * boards: all of those are patterns in world space, so they are drawn here
 * from the fragment's world position instead of
 * from image textures: nothing to download, no visible tiling, and no UVs
 * needed — which matters, because every mesh is a merged batch with position,
 * normal and colour only (core/batch.ts).
 *
 * Each pattern writes three things: a base-colour multiplier, a roughness
 * offset, and a height used for bump shading (mortar and joints sit back).
 */
const COMMON = /* glsl */ `
varying vec3 vWPos;
varying vec3 vWNormal;
uniform float uTime;
uniform float uNight;
uniform float uWet;
uniform float uSnow;
uniform float uWind;

float h31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { return 0.5 * vnoise(p) + 0.25 * vnoise(p * 2.03) + 0.125 * vnoise(p * 4.01); }

// the face's own 2D coordinates: horizontal along the wall, up the wall; or x/z on the ground
vec2 facePlane(vec3 p, vec3 n) {
  vec3 a = abs(n);
  if (a.y > 0.8) return p.xz;
  return vec2(a.x > a.z ? p.z : p.x, p.y);
}

// bricks, blocks or setts of size s with joint width j; returns (joint mask 0..1, per-unit random)
vec2 bond(vec2 uv, vec2 s, float j) {
  float row = floor(uv.y / s.y);
  uv.x += mod(row, 2.0) * 0.5 * s.x;
  vec2 cell = floor(uv / s);
  vec2 f = fract(uv / s) * s;
  vec2 e = min(f, s - f);
  float joint = 1.0 - smoothstep(0.0, j, min(e.x, e.y));
  joint *= 1.0 - smoothstep(j * 0.5, j * 2.5, length(fwidth(uv)));
  return vec2(joint, h21(cell + row * 7.0));
}

void surface(inout vec3 col, inout float rough, out float height) {
  vec3 p = vWPos;
  vec3 n = normalize(vWNormal);
  height = 0.0;
  // How many metres one pixel covers here. A joint or seam finer than a couple
  // of pixels only makes moiré, so patterns fade to their average as it grows.
  float fw = length(fwidth(p));
  float near = 1.0 - smoothstep(0.012, 0.05, fw);
  #if SURFACE == 1 // plaster: broad mottling, fine grain, weathering at the plinth and under the eaves
    float m = fbm(p * 0.35) - 0.5;
    float g = vnoise(p * 9.0) - 0.5;
    float plinth = 1.0 - smoothstep(0.4, 2.2, p.y);
    col *= 1.0 + m * 0.14 + g * 0.03;
    col *= 1.0 - 0.15 * plinth * (0.6 + 0.4 * fbm(p * 1.3));
    height = g * 0.4 + m * 0.2;
  #elif SURFACE == 2 // brick, running bond, 0.25 x 0.065 m with 12 mm mortar
    vec2 b = bond(facePlane(p, n), vec2(0.25, 0.075), 0.012);
    vec3 mortar = vec3(0.72, 0.68, 0.62);
    col *= mix(0.9 + b.y * 0.22, 1.0, 0.0);
    col = mix(col, mortar * 0.8, b.x * 0.85);
    rough += b.x * 0.06;
    height = -b.x;
  #elif SURFACE == 3 // limestone ashlar: courses 0.35 m, blocks 0.6-0.9 m
    vec2 b = bond(facePlane(p, n), vec2(0.75, 0.35), 0.008);
    col *= 0.94 + b.y * 0.1 + (fbm(p * 2.0) - 0.5) * 0.08;
    col *= 1.0 - b.x * 0.18;
    height = -b.x * 0.7;
  #elif SURFACE == 4 // granite: setts on the ground, ashlar on walls; ±0.04 L per sett
    if (abs(n.y) > 0.8) {
      vec2 b = bond(p.xz, vec2(0.14, 0.12), 0.02);
      col *= 0.92 + b.y * 0.16 + (vnoise(p * 6.0) - 0.5) * 0.08;
      col *= 1.0 - b.x * 0.35;
      rough += b.x * 0.1;
      height = -b.x;
    } else {
      vec2 b = bond(facePlane(p, n), vec2(0.6, 0.3), 0.01);
      col *= 0.95 + b.y * 0.1;
      col *= 1.0 - b.x * 0.2;
      height = -b.x * 0.6;
    }
  #elif SURFACE == 5 // clay tile: courses 0.25 m, tiles 0.22 m, moss on the shaded side
    vec3 ridge = normalize(cross(n, vec3(0.0, 1.0, 0.0)) + 1e-5);
    vec2 uv = vec2(dot(p, ridge), p.y / max(0.3, length(n.xz)));
    vec2 b = bond(uv, vec2(0.22, 0.25), 0.03);
    float course = fract(uv.y / 0.25);
    col *= 0.88 + b.y * 0.22;
    col *= 0.85 + 0.15 * smoothstep(0.0, 0.85, course);
    float moss = smoothstep(0.55, 0.8, fbm(p * 0.6)) * step(n.z, -0.2);
    col = mix(col, vec3(0.37, 0.42, 0.24), moss * 0.6);
    height = course * 0.6 - b.x * 0.4;
  #elif SURFACE == 6 // sheet metal and copper: standing seams every 0.55 m down the slope
    vec3 ridge = normalize(cross(n, vec3(0.0, 1.0, 0.0)) + 1e-5);
    float s = fract(dot(p, ridge) / 0.55);
    float seam = (1.0 - smoothstep(0.0, 0.035, min(s, 1.0 - s))) * near;
    float patina = fbm(p * 0.5) - 0.5;
    col *= 1.0 + patina * 0.18;
    col *= 1.0 + seam * 0.25;
    rough += patina * 0.1;
    height = seam;
  #elif SURFACE == 7 // timber: vertical boards 0.15 m, grain
    vec2 uv = facePlane(p, n);
    float s = fract(uv.x / 0.15);
    float gap = (1.0 - smoothstep(0.0, 0.05, min(s, 1.0 - s))) * near;
    float grain = vnoise(vec3(uv.x * 40.0, uv.y * 2.0, 0.0));
    col *= (0.9 + h21(vec2(floor(uv.x / 0.15), 3.0)) * 0.15) * (0.94 + grain * 0.1);
    col *= 1.0 - gap * 0.4;
    height = -gap;
  #elif SURFACE == 8 // joinery oak: grain only — boards would chop a window frame into blocks
    vec3 a = abs(n);
    float grain = vnoise(a.y > 0.8 ? vec3(p.x * 30.0, p.z * 2.0, 0.0) : vec3(p.x * 30.0 + p.z * 30.0, p.y * 2.0, 0.0));
    col *= 0.93 + grain * 0.12 * near;
  #elif SURFACE == 10 // glass: its vertex colour says whether it is lit (Batch: white = dark)
    col = diffuse;
  #elif SURFACE == 11 // leaves: a little variation clump to clump
    col *= 0.85 + fbm(p * 0.9) * 0.3;
  #elif SURFACE == 9 // ground: the vertex colour is the ground (gravel, garden, rock); this only weathers it
    float m = fbm(p * 0.08);
    float fine = vnoise(p * 3.0) - 0.5;
    col *= 0.86 + m * 0.28 + fine * 0.1 * near;
    height = fine * near;
  #endif
  #if SURFACE == 2 || SURFACE == 3 || SURFACE == 4 || SURFACE == 5 || SURFACE == 6 || SURFACE == 9
    // rain: stone and roofs darken and gloss; puddles gather in the setts and on flat ground
    if (uWet > 0.0) {
      float puddle = smoothstep(0.55, 0.7, fbm(p * 0.35)) * step(0.92, n.y);
      col *= 1.0 - 0.3 * uWet;
      rough = mix(rough, -0.55, uWet * 0.6) - puddle * uWet * 0.6;
      height *= 1.0 - puddle * uWet;
    }
  #endif
  // snow settles on whatever faces the sky
  if (uSnow > 0.0) {
    float cover = smoothstep(0.45, 0.8, n.y) * smoothstep(0.25, 0.6, uSnow + fbm(p * 0.7) * 0.4 - 0.2);
    #if SURFACE == 4
      // the lanes are swept: the plan must still read under snow
      cover *= 0.3;
    #endif
    col = mix(col, vec3(0.92, 0.94, 0.97), cover);
    rough = mix(rough, 0.2, cover);
  }
}
`;

/**
 * The roof cut-away: xyz a point at a selected figure's feet, w a
 * radius. Every building fragment inside that cylinder and more than head
 * height above the point is not drawn, so the map camera sees down into the
 * lane. w = 0 turns it off. One uniform, shared by every material.
 */
export const cutaway = { value: new THREE.Vector4(0, 0, 0, 0) };

/** Materials the cut-away opens: what a building is made of, not the ground or the people. */
const CUT = new Set(["plaster", "brick", "limestone", "clay_tile", "sheet_metal", "copper", "falu_timber", "oak", "glass", "iron", "leaf"]);

const SURFACE_OF: Partial<Record<MaterialName | "ground", number>> = {
  ground: 9,
  glass: 10,
  leaf: 11,
  plaster: 1,
  brick: 2,
  limestone: 3,
  granite: 4,
  clay_tile: 5,
  sheet_metal: 6,
  copper: 6,
  falu_timber: 7,
  oak: 8,
  tarred_wood: 7,
};

/** Give `material` its surface pattern. Materials without one (glass, iron, brass, cloth, water) are left alone. */
export function applySurface(material: THREE.MeshStandardMaterial, name: MaterialName | "ground", bumpScale = 0.6) {
  const id = SURFACE_OF[name] ?? 0;
  const cut = CUT.has(name) ? 1 : 0;
  material.defines = { ...material.defines, SURFACE: id, CUTAWAY: cut };
  material.customProgramCacheKey = () => `surface-${id}-${cut}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBump = { value: bumpScale };
    shader.uniforms.uCut = cutaway;
    Object.assign(shader.uniforms, world);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNormal;\nuniform float uTime;\nuniform float uWind;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #if SURFACE == 11
          // the linden's crown sways in the westerly, more at the top
          {
            vec3 wp = (modelMatrix * vec4(transformed, 1.0)).xyz;
            float sway = sin(uTime * 1.3 + wp.x * 0.15 + wp.z * 0.1) * 0.5 + sin(uTime * 2.9 + wp.z * 0.3) * 0.2;
            transformed.x += sway * uWind * 0.25 * max(0.0, transformed.y - 6.0) * 0.12;
          }
        #endif
        #ifdef USE_INSTANCING
          vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vWNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vWNormal = normalize(mat3(modelMatrix) * objectNormal);
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uBump;\nuniform vec4 uCut;\n${COMMON}`)
      .replace(
        "#include <clipping_planes_fragment>",
        /* glsl */ `#include <clipping_planes_fragment>
        #if CUTAWAY == 1
          if (uCut.w > 0.0 && distance(vWPos.xz, uCut.xz) < uCut.w && vWPos.y > uCut.y + 2.4) discard;
        #endif`,
      )
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\nfloat sfRough = 0.0;\nfloat sfHeight = 0.0;\nsurface(diffuseColor.rgb, sfRough, sfHeight);",
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + sfRough, 0.04, 1.0);")
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        #if SURFACE == 10
          // a lit window glows at night; a lane lamp at a quarter of it
          if (vColor.b < 0.95) totalEmissiveRadiance += vColor.rgb * uNight * (vColor.b > 0.35 ? 2.2 : 9.0);
        #endif`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `#include <normal_fragment_maps>
        {
          // bump from the pattern's height, by screen-space derivatives (Mikkelsen 2010)
          vec3 vp = -vViewPosition;
          vec3 dpx = dFdx(vp), dpy = dFdy(vp);
          float dhx = dFdx(sfHeight) * uBump * 0.02, dhy = dFdy(sfHeight) * uBump * 0.02;
          vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
          normal = normalize(abs(det) * normal - grad);
        }`,
      );
  };
}
