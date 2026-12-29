import * as THREE from "three";
import type { Quality } from "../core/quality";
import type { System } from "../core/system";
import { waterMirror } from "./mirror";
import { world } from "./uniforms";

/**
 * The water round the islands.
 *
 * Mälaren to the west and Saltsjön to the east: the same sheet,
 * calmer and darker on the fresh side, bluer and rougher on the Baltic side.
 * Gerstner waves are summed in the vertex shader, their count set by the
 * quality preset; normals come from the same sum, so the sky's reflection
 * (the PBR environment, with fresnel) rides on the waves — and, on med and
 * high, the town's: a planar reflection (render/mirror.ts) read where each
 * wave's slope sends it. Each vertex knows
 * how far it is from the nearest shore — baked once from the islands' outlines — which
 * gives the colour its depth and puts foam against the quays.
 */
type XZ = [number, number];

const SIZE = 2600;
const SEGMENTS = 300;

function shoreDistance(x: number, z: number, shores: XZ[][]): number {
  let d = Infinity;
  for (const poly of shores)
    for (let i = 0; i < poly.length; i++) {
      const [ax, az] = poly[i]!;
      const [bx, bz] = poly[(i + 1) % poly.length]!;
      const vx = bx - ax;
      const vz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
      d = Math.min(d, Math.hypot(x - ax - vx * t, z - az - vz * t));
    }
  return d;
}

export class Water implements System {
  readonly mesh: THREE.Mesh;
  readonly far: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;

  /** `shores`: every outline the water meets: the islands' quays */
  constructor(shores: XZ[][], q: Quality, ferry: THREE.Vector4) {
    const g = new THREE.PlaneGeometry(SIZE, SIZE, SEGMENTS, SEGMENTS).rotateX(-Math.PI / 2);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const shore = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) shore[i] = Math.min(200, shoreDistance(pos.getX(i), pos.getZ(i), shores));
    g.setAttribute("aShore", new THREE.BufferAttribute(shore, 1));
    g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(1), 3));

    // envMapIntensity: the scene's environment is set low for stone and plaster;
    // open water at a grazing angle is nearly a mirror of the sky
    this.material = new THREE.MeshStandardMaterial({ color: "#34566a", roughness: 0.05, metalness: 0, vertexColors: true, envMapIntensity: 1.1 });
    this.material.name = "water";
    const waves = Math.max(1, q.waves);
    this.material.customProgramCacheKey = () => `water-${waves}`;
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, world, waterMirror, { uFerry: { value: ferry } });
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          /* glsl */ `#include <common>
          attribute float aShore;
          uniform float uTime;
          uniform float uWind;
          varying float vShore;
          varying vec3 vWaterPos;
          // (direction degrees toward, wavelength m, amplitude m, steepness). Only swells
          // long enough for the grid (8.7 m) to carry; the ripples are drawn per pixel.
          const int WAVES = ${waves};
          vec4 waveOf(int i) {
            if (i == 0) return vec4(95.0, 38.0, 0.26, 0.35);
            if (i == 1) return vec4(70.0, 26.0, 0.14, 0.4);
            if (i == 2) return vec4(118.0, 44.0, 0.18, 0.3);
            return vec4(84.0, 30.0, 0.09, 0.45);
          }
          // Mälaren (west) is sheltered; the Baltic (east) is not
          float exposure(vec3 p) { return mix(0.35, 1.0, smoothstep(-260.0, 260.0, p.x)); }
          vec3 gerstner(vec3 p, inout vec3 tangent, inout vec3 binormal) {
            vec3 o = vec3(0.0);
            float ex = exposure(p) * (0.6 + uWind);
            // waves die down in the shallows against the quay
            float shoal = smoothstep(0.0, 30.0, aShore);
            for (int i = 0; i < WAVES; i++) {
              vec4 w = waveOf(i);
              float a = radians(w.x);
              vec2 d = vec2(sin(a), -cos(a));
              float k = 6.2831853 / w.y;
              float c = sqrt(9.8 / k);
              float amp = w.z * ex * shoal;
              float f = k * (dot(d, p.xz) - c * uTime);
              float q = w.w / (k * max(amp, 1e-4) * float(WAVES));
              o.x += q * amp * d.x * cos(f);
              o.z += q * amp * d.y * cos(f);
              o.y += amp * sin(f);
              tangent += vec3(-q * d.x * d.x * k * amp * sin(f), d.x * k * amp * cos(f), -q * d.x * d.y * k * amp * sin(f));
              binormal += vec3(-q * d.x * d.y * k * amp * sin(f), d.y * k * amp * cos(f), -q * d.y * d.y * k * amp * sin(f));
            }
            return o;
          }`,
        )
        .replace(
          "#include <beginnormal_vertex>",
          /* glsl */ `
          vec3 wp0 = (modelMatrix * vec4(position, 1.0)).xyz;
          vec3 tangent0 = vec3(1.0, 0.0, 0.0);
          vec3 binormal0 = vec3(0.0, 0.0, 1.0);
          vec3 disp = gerstner(wp0, tangent0, binormal0);
          vec3 objectNormal = normalize(cross(binormal0, tangent0));`,
        )
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `vec3 transformed = position + disp;
          vShore = aShore;
          vWaterPos = wp0 + disp;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          /* glsl */ `#include <common>
          varying float vShore;
          varying vec3 vWaterPos;
          uniform float uTime;
          uniform float uNight;
          uniform vec4 uFerry;
          uniform sampler2D uMirror;
          uniform mat4 uMirrorMatrix;
          uniform float uMirrorOn;
          float wh(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
          float wn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }`,
        )
        .replace(
          "#include <color_fragment>",
          /* glsl */ `#include <color_fragment>
          {
            // Mälaren's colour on the west, Saltsjön's on the east; lighter over the shallows
            vec3 malaren = vec3(0.028, 0.068, 0.072);
            vec3 saltsjon = vec3(0.034, 0.092, 0.142);
            vec3 deep = mix(malaren, saltsjon, smoothstep(-260.0, 260.0, vWaterPos.x));
            vec3 shallow = deep * 1.9 + vec3(0.0, 0.018, 0.012);
            diffuseColor.rgb = mix(shallow, deep, smoothstep(0.0, 40.0, vShore));
            // foam: a broken line against every quay and skerry, and on crests
            float n = wn(vWaterPos.xz * 0.9 + uTime * 0.3) * 0.6 + wn(vWaterPos.xz * 2.7 - uTime * 0.2) * 0.4;
            float foam = smoothstep(0.55, 0.9, n) * (1.0 - smoothstep(0.5, 3.5, vShore));
            foam += smoothstep(0.32, 0.5, vWaterPos.y) * smoothstep(0.6, 0.9, n) * 0.6;
            // A broken bow wave and twin trails of foam in the ferry's frame.
            vec2 rel = vWaterPos.xz - uFerry.xy;
            if (dot(rel, rel) < 3600.0) {
              float aft = 10.0 - dot(rel, uFerry.zw);
              float side = abs(dot(rel, vec2(uFerry.w, -uFerry.z)));
              float edge = abs(side - min(aft * 0.49, 1.8 + aft * 0.21));
              float wash = 1.0 - smoothstep(0.12, 0.7 + max(0.0, aft) * 0.05, edge + n - 0.5);
              wash += smoothstep(17.0, 23.0, aft) * (1.0 - smoothstep(1.8, 4.4, side)) * 0.52;
              foam += wash * smoothstep(0.0, 3.0, aft) * (1.0 - smoothstep(13.0, 55.0, aft)) * n * 1.7;
            }
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.88, 0.9) * (1.0 - 0.8 * uNight), clamp(foam, 0.0, 1.0));
          }`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          /* glsl */ `#include <normal_fragment_maps>
          {
            // ripples: two scrolling noise layers as a bump, too small for the grid
            vec2 p = vWaterPos.xz;
            float h = wn(p * 0.55 + vec2(uTime * 0.35, uTime * 0.12)) * 0.6 + wn(p * 1.7 - vec2(uTime * 0.2, -uTime * 0.4)) * 0.4;
            vec3 vp = -vViewPosition;
            vec3 dpx = dFdx(vp), dpy = dFdy(vp);
            float dhx = dFdx(h) * 0.05, dhy = dFdy(h) * 0.05;
            vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
            float det = dot(dpx, r1);
            normal = normalize(abs(det) * normal - sign(det) * (dhx * r1 + dhy * r2));
          }`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.04, 0.35, smoothstep(0.3, 0.8, wn(vWaterPos.xz * 0.05 + uTime * 0.02)) * 0.4);`,
        )
        .replace(
          "#include <aomap_fragment>",
          /* glsl */ `
          if (uMirrorOn > 0.5) {
            vec4 mp = uMirrorMatrix * vec4(vWaterPos.x, 0.0, vWaterPos.z, 1.0);
            vec3 nw = inverseTransformDirection(normal, viewMatrix);
            float far = length(vViewPosition);
            // a slope throws the reflection aside, less on the screen the further off it is; and stretches it towards the eye
            vec2 bend = nw.xz * vec2(0.5, 0.9) * mix(0.55, 0.16, smoothstep(10.0, 220.0, far));
            vec2 muv = mp.xy / mp.w + bend;
            vec2 smear = vec2(0.0, 0.006 + 0.02 * roughnessFactor);
            vec3 m = (texture2D(uMirror, muv).rgb * 2.0 + texture2D(uMirror, muv + smear).rgb + texture2D(uMirror, muv - smear).rgb) * 0.25;
            float nv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
            float fres = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
            reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, min(m, vec3(16.0)) * fres, (1.0 - 0.8 * smoothstep(0.6, 0.95, diffuseColor.r)));
          }
          #include <aomap_fragment>`,
        );
    };

    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.name = "water";
    this.mesh.receiveShadow = true;

    // past the waves' grid, a flat sheet to the horizon in the Baltic's colour
    const farG = new THREE.RingGeometry(SIZE * 0.49, 12_000, 64, 1).rotateX(-Math.PI / 2);
    farG.setAttribute("color", new THREE.BufferAttribute(new Float32Array(farG.getAttribute("position").count * 3).fill(1), 3));
    this.far = new THREE.Mesh(farG, new THREE.MeshStandardMaterial({ color: "#1c3a4a", roughness: 0.06, metalness: 0, vertexColors: true, envMapIntensity: 1.1 }));
    this.far.position.y = -0.05;
    this.far.name = "water-far";
  }

  update() {}

  dispose() {
    this.mesh.geometry.dispose();
    this.far.geometry.dispose();
    this.material.dispose();
    (this.far.material as THREE.Material).dispose();
  }
}
