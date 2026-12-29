import * as THREE from "three";
import { world } from "../render/uniforms";
import { streetMirror } from "../render/mirror";

/**
 * Rain and snow on the city's surfaces, on top of whatever each already draws.
 *
 * - **Wet** (`uWet`): stone and asphalt darken and take a film of water; in
 *   the hollows it stands as puddles, smooth and dark, that hold the town
 *   upside down — the planar reflection of render/mirror.ts, read at the
 *   fragment's own place on the screen — and are ringed by the drops.
 * - **Snow** (`uSnow`): settles on what faces the sky, thinner and dirtier on
 *   a road (`road`), where the wheels keep two dark tracks open
 *   (city/roads.ts); it takes the texture's relief with it.
 *
 * It works on the physical inputs (albedo, roughness, normal) just before
 * three.js lights them, so the sun, the lamps and the environment all treat a
 * wet stone as wet.
 */
export interface Weathering {
  /** 0..1: how much this surface darkens when wet; 0 leaves it dry (a roof sheds its water) */
  porous?: number;
  /** water stands on it, and it mirrors the street */
  puddles?: boolean;
  /** 0..1: how much of the snow stays */
  snow?: number;
}

const PARS_V = /* glsl */ `
varying vec3 vWxPos;
varying vec3 vWxN;
`;
const PARS_F = /* glsl */ `
varying vec3 vWxPos;
varying vec3 vWxN;
uniform float uWet;
uniform float uSnow;
uniform float uWxTime;
uniform sampler2D uMirror;
uniform mat4 uMirrorMatrix;
uniform float uMirrorOn;
uniform float uMirrorY;
float wxPuddle = 0.0;
float wxFilm = 0.0;
float wxHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float wxNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), f.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// the slope a falling drop's ring gives the water, a drop per cell on its own clock
vec2 wxRing(vec2 p, float t) {
  vec2 c = floor(p);
  float h = wxHash(c);
  vec2 d = fract(p) - 0.5 - (vec2(wxHash(c + 7.1), wxHash(c + 3.7)) - 0.5) * 0.4;
  float r = length(d);
  float k = fract(t + h);
  float w = sin((r - k * 0.5) * 60.0) * smoothstep(0.08, 0.0, abs(r - k * 0.5)) * (1.0 - k);
  return d / max(r, 1e-3) * w;
}
`;

const surface = (o: Required<Weathering>) => /* glsl */ `
{
  float up = clamp(vWxN.y, 0.0, 1.0);
  ${
    o.porous > 0
      ? /* glsl */ `
  if (uWet > 0.001) {
    float open = smoothstep(0.55, 0.9, up);
    wxFilm = uWet * open;
    diffuseColor.rgb *= 1.0 - ${o.porous.toFixed(2)} * uWet * mix(0.35, 1.0, open);
    roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.42 + 0.06, uWet * mix(0.4, 1.0, open));
    ${
      o.puddles
        ? /* glsl */ `
    float hollow = wxNoise(vWxPos.xz * 0.21) * 0.65 + wxNoise(vWxPos.xz * 0.83 + 11.0) * 0.35;
    wxPuddle = smoothstep(0.56, 0.68, hollow + 0.12 * (uWet - 1.0)) * smoothstep(0.965, 0.995, up) * uWet;
    diffuseColor.rgb *= 1.0 - 0.45 * wxPuddle;
    roughnessFactor = mix(roughnessFactor, 0.03, wxPuddle);
    vec2 ring = (wxRing(vWxPos.xz * 2.3, uWxTime * 1.3) + wxRing(vWxPos.xz * 3.7 + 5.0, uWxTime * 1.7)) * 0.14 * uWet;
    vec3 still = normalize((viewMatrix * vec4(vWxN + vec3(ring.x, 0.0, ring.y), 0.0)).xyz);
    normal = normalize(mix(normal, still, max(wxPuddle, 0.35 * wxFilm)));`
        : ""
    }
  }`
      : ""
  }
  ${
    o.snow > 0
      ? /* glsl */ `
  if (uSnow > 0.001) {
    float lie = wxNoise(vWxPos.xz * 0.35) * 0.55 + wxNoise(vWxPos.xz * 1.9) * 0.3 + wxNoise(vWxPos.xz * 9.0) * 0.15;
    float cover = smoothstep(0.42, 0.78, up) * smoothstep(0.62 - 0.55 * ${o.snow.toFixed(2)}, 0.86 - 0.5 * ${o.snow.toFixed(2)}, lie + 0.35 * (uSnow - 1.0)) * mix(0.72, 1.0, ${o.snow.toFixed(2)});
    vec3 white = mix(vec3(0.42, 0.41, 0.40), vec3(0.8, 0.83, 0.88), smoothstep(0.2, 0.8, ${o.snow.toFixed(2)}));
    diffuseColor.rgb = mix(diffuseColor.rgb, white * (0.9 + 0.14 * wxNoise(vWxPos.xz * 23.0)), cover);
    roughnessFactor = mix(roughnessFactor, 0.78, cover);
    metalnessFactor *= 1.0 - cover;
    normal = normalize(mix(normal, normalize((viewMatrix * vec4(vWxN, 0.0)).xyz), cover * 0.7));
    wxFilm *= 1.0 - cover;
    wxPuddle *= 1.0 - cover;
  }`
      : ""
  }
}
#include <lights_physical_fragment>`;

const REFLECT = /* glsl */ `
#ifdef WX_MIRROR
if (uMirrorOn > 0.5 && wxFilm > 0.01) {
  // the mirror lies flat at one height; the hill carries the street off it, and the reflection fades with that
  float level = 1.0 - smoothstep(0.35, 1.6, abs(vWxPos.y - uMirrorY));
  vec4 mp = uMirrorMatrix * vec4(vWxPos.x, uMirrorY, vWxPos.z, 1.0);
  vec3 nw = inverseTransformDirection(normal, viewMatrix);
  vec2 muv = mp.xy / mp.w + nw.xz * mix(0.22, 0.045, wxPuddle);
  float nv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  float fres = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  // the film on the stone between the puddles is broken by the stone: a smear, read from a few taps down the street
  vec3 m = texture2D(uMirror, muv).rgb;
  if (wxPuddle < 0.9) m = (m + texture2D(uMirror, muv + vec2(0.0, 0.018)).rgb + texture2D(uMirror, muv - vec2(0.0, 0.018)).rgb + texture2D(uMirror, muv + vec2(0.006, 0.036)).rgb) * 0.25;
  float k = level * max(wxPuddle, 0.4 * wxFilm);
  reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, min(m, vec3(12.0)) * fres, k);
}
#endif
#include <aomap_fragment>`;

/** Let the weather at a city material, keeping whatever shader hook it already has. Call before `lampLit` and `prepare`. */
export function weathered(m: THREE.MeshStandardMaterial, w: Weathering, mirror: boolean) {
  const o = { porous: 0, puddles: false, snow: 0, ...w };
  const own = m.onBeforeCompile;
  const ownKey = m.customProgramCacheKey.bind(m);
  const mirrored = mirror && o.puddles;
  if (mirrored) (m.defines ??= {}).WX_MIRROR = "";
  m.onBeforeCompile = (shader, renderer) => {
    own.call(m, shader, renderer);
    Object.assign(shader.uniforms, { uWet: world.uWet, uSnow: world.uSnow, uWxTime: world.uTime }, streetMirror);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${PARS_V}`)
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWxPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWxN = normalize(mat3(modelMatrix) * objectNormal);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${PARS_F}`)
      .replace("#include <lights_physical_fragment>", surface(o))
      .replace("#include <aomap_fragment>", REFLECT);
  };
  m.customProgramCacheKey = () => `${ownKey()}-wx${o.porous}${o.puddles}${o.snow}${mirrored}`;
}
