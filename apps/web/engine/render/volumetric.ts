import * as THREE from "three";
import { Pass } from "postprocessing";
import { lampLight } from "../city/lamp-light";
import type { Shadows } from "./shadows";
import { world } from "./uniforms";

/**
 * Light in the air: shafts between the houses and through the lindens, the
 * glow under a street lantern on a misty night, a car's beams in the snow.
 *
 * Every other pixel each way, a ray is walked from the eye to what the pixel
 * shows. At each step the air gives a little of the light that reaches it back
 * towards the eye:
 *
 * - the sun's (or the moon's), where the shadow cascades (render/shadows.ts)
 *   say it reaches — more of it looking towards the sun, as air scatters;
 * - the street lights', read from the same two maps that light the ground
 *   (city/lamp-light.ts), so a hundred lanterns cost two texture reads;
 * - the driven car's headlights, a cone from its nose.
 *
 * The steps start at a jittered offset, which turns their banding into a grain
 * the upsampling averages away: four neighbours, each weighed by how near its
 * depth is to the pixel's, so no shaft bleeds over a wall's edge.
 *
 * How thick the air is follows the weather (`density`): almost nothing on a
 * clear noon, plenty in rain and snow.
 */
export interface Beam {
  on: number;
  position: THREE.Vector3;
  direction: THREE.Vector3;
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

const march = (cascades: number, steps: number) => /* glsl */ `
precision highp sampler2DShadow;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSun;
uniform float uDensity;
uniform float uFar;
uniform float uTime;
uniform float uLamp;
uniform sampler2D uLampMap;
uniform sampler2D uLampTint;
uniform vec4 uLampBox;
uniform float uLampGround;
uniform float uLampPower;
uniform float uBeamOn;
uniform vec3 uBeamAt;
uniform vec3 uBeamDir;
${Array.from({ length: cascades }, (_, i) => `uniform sampler2DShadow uShadow${i};\nuniform mat4 uShadowMatrix${i};`).join("\n")}

float phase(float c, float g) { float k = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (12.566 * k * sqrt(k)); }

// the first cascade whose map holds the point: the nearest is the finest
float sunAt(vec3 p) {
  vec4 s;
  ${Array.from(
    { length: cascades },
    (_, i) => `s = uShadowMatrix${i} * vec4(p, 1.0); s.xyz /= s.w;
  if (all(greaterThan(s.xy, vec2(0.01))) && all(lessThan(s.xy, vec2(0.99))) && s.z < 1.0) return texture(uShadow${i}, vec3(s.xy, s.z - 0.0006));`,
  ).join("\n  ")}
  return 1.0;
}

vec3 lampsAt(vec3 p) {
  vec2 luv = (p.xz - uLampBox.xy) * uLampBox.zw;
  if (any(lessThan(luv, vec2(0.0))) || any(greaterThan(luv, vec2(1.0)))) return vec3(0.0);
  vec3 t = texture(uLampTint, luv).rgb;
  vec3 lm = texture(uLampMap, luv).rgb;
  float h = lm.b * 32.0;
  vec3 off = vec3((lm.r - 0.5) * 44.0, uLampGround + h - p.y, (lm.g - 0.5) * 44.0);
  // the lantern's hood keeps the light under it
  float under = smoothstep(-0.6, 0.5, off.y);
  return t * t * 4.0 * under / (0.6 + dot(off, off));
}

void main() {
  float depth = texture(tDepth, vUv).r;
  vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec3 vp = v.xyz / v.w;
  float len = min(length(vp), uFar);
  vec3 dir = normalize((uCamWorld * vec4(vp, 0.0)).xyz);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + fract(uTime * 7.13));
  vec3 sum = vec3(0.0);
  vec3 sunIn = uSun * (0.75 * phase(dot(dir, uSunDir), 0.72) + 0.25 / 12.566);
  float seen = 1.0;
  float t0 = 0.0;
  for (int i = 0; i < ${steps}; i++) {
    // steps that grow with distance: the near air is where the detail is
    float a = float(i + 1) / ${steps.toFixed(1)};
    float t1 = len * a * a;
    float dt = t1 - t0;
    vec3 p = uEye + dir * (t0 + dt * jitter);
    // thicker near the ground and the water
    float d = uDensity * (0.35 + 0.65 * exp(-max(p.y - 2.0, 0.0) * 0.06));
    vec3 light = sunIn * sunAt(p);
    if (uLamp > 0.01) light += lampsAt(p) * uLamp * uLampPower * 0.55;
    if (uBeamOn > 0.01) {
      vec3 b = p - uBeamAt;
      float along = max(dot(b, uBeamDir), 0.0);
      float cosB = along / max(length(b), 0.01);
      light += vec3(1.0, 0.93, 0.82) * uBeamOn * smoothstep(0.86, 0.985, cosB) * 5.0 / (6.0 + dot(b, b) * 0.12);
    }
    sum += light * d * dt * seen;
    seen *= exp(-d * dt);
    t0 = t1;
  }
  gl_FragColor = vec4(min(sum, vec3(6.0)), len);
}`;

const COMPOSITE = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tLight;
uniform mat4 uProjInv;
uniform vec2 uTexel;
uniform float uFar;
void main() {
  vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, texture2D(tDepth, vUv).r * 2.0 - 1.0, 1.0);
  float len = min(length(v.xyz / v.w), uFar);
  vec3 sum = vec3(0.0);
  float w = 1e-4;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec4 s = texture2D(tLight, vUv + vec2(float(i), float(j)) * uTexel);
      float k = (i == 0 && j == 0 ? 1.0 : 0.6) / (0.03 + abs(s.a - len) / max(len, 1.0));
      sum += s.rgb * k;
      w += k;
    }
  vec4 c = texture2D(tColor, vUv);
  // one bad pixel (a normal of no length, somewhere) would be spread over a quarter of the screen by the bloom
  if (any(isnan(c.rgb)) || any(isinf(c.rgb))) c.rgb = vec3(0.0);
  gl_FragColor = vec4(c.rgb + sum / w, c.a);
}`;

export class VolumetricPass extends Pass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly march: THREE.ShaderMaterial;
  private readonly mix: THREE.ShaderMaterial;
  private readonly inv = new THREE.Matrix4();
  /** the car's headlights, if it is being driven (`Engine`) */
  beam: (() => Beam | null) | null = null;
  /** 0..1: how misty, for the density (render/sky.ts `mist`) */
  mist = 0;

  constructor(
    private readonly view: THREE.PerspectiveCamera,
    private readonly shadows: Shadows,
    private readonly sun: { direction: THREE.Vector3; color: THREE.Color; strength: () => number },
    steps: number,
  ) {
    super("VolumetricPass");
    this.needsDepthTexture = true;
    const n = shadows.csm?.lights.length ?? 0;
    const u: Record<string, THREE.IUniform> = {
      tDepth: { value: null },
      uProjInv: { value: this.inv },
      uCamWorld: { value: view.matrixWorld },
      uEye: { value: new THREE.Vector3() },
      uSunDir: { value: sun.direction },
      uSun: { value: new THREE.Color() },
      uDensity: { value: 0 },
      uFar: { value: 160 },
      uTime: world.uTime,
      uLamp: world.uLamp,
      uBeamOn: { value: 0 },
      uBeamAt: { value: new THREE.Vector3() },
      uBeamDir: { value: new THREE.Vector3(0, 0, 1) },
      ...lampLight,
    };
    for (let i = 0; i < n; i++) {
      u[`uShadow${i}`] = { value: null };
      u[`uShadowMatrix${i}`] = { value: new THREE.Matrix4() };
    }
    const o = { vertexShader: VERT, depthTest: false, depthWrite: false, toneMapped: false } as const;
    this.march = new THREE.ShaderMaterial({ ...o, uniforms: u, fragmentShader: march(n, steps) });
    this.mix = new THREE.ShaderMaterial({ ...o, uniforms: { tColor: { value: null }, tDepth: u.tDepth!, tLight: { value: this.target.texture }, uProjInv: u.uProjInv!, uTexel: { value: new THREE.Vector2() }, uFar: u.uFar! }, fragmentShader: COMPOSITE });
  }

  override setDepthTexture(t: THREE.Texture) {
    this.march.uniforms.tDepth!.value = t;
  }

  override setSize(w: number, h: number) {
    this.target.setSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    this.mix.uniforms.uTexel!.value.set(1 / this.target.width, 1 / this.target.height);
  }

  override render(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget | null) {
    const u = this.march.uniforms;
    let ready = !!this.shadows.csm;
    this.shadows.csm?.lights.forEach((l, i) => {
      const map = l.shadow.map?.depthTexture ?? null;
      u[`uShadow${i}`]!.value = map;
      u[`uShadowMatrix${i}`]!.value = l.shadow.matrix;
      if (!map) ready = false;
    });
    this.inv.copy(this.view.projectionMatrix).invert();
    u.uEye!.value.setFromMatrixPosition(this.view.matrixWorld);
    u.uSun!.value.copy(this.sun.color).multiplyScalar(this.sun.strength());
    u.uDensity!.value = 0.00045 + 0.0055 * this.mist + 0.0022 * world.uLamp.value;
    const beam = this.beam?.();
    u.uBeamOn!.value = beam?.on ?? 0;
    if (beam) {
      u.uBeamAt!.value.copy(beam.position);
      u.uBeamDir!.value.copy(beam.direction);
    }
    // before the first shadow maps are drawn there is nothing to march through: a clear target
    renderer.setRenderTarget(this.target);
    if (ready) {
      this.fullscreenMaterial = this.march;
      renderer.render(this.scene, this.camera);
    } else renderer.clear();
    this.mix.uniforms.tColor!.value = input.texture;
    this.fullscreenMaterial = this.mix;
    renderer.setRenderTarget(this.renderToScreen ? null : output);
    renderer.render(this.scene, this.camera);
  }

  override dispose() {
    this.target.dispose();
    this.march.dispose();
    this.mix.dispose();
    super.dispose();
  }
}
