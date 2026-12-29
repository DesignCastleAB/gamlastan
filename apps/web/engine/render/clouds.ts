import * as THREE from "three";
import type { System } from "../core/system";
import { world } from "./uniforms";

/**
 * A cloud layer over the island.
 *
 * A dome far out, whose fragment shader marches through a thin slab of 3D
 * noise along the view ray — `steps` samples, from the quality preset — and
 * lights what it finds from the sun: bright on the sun side, grey underneath,
 * gold at the golden hour, dark at night. `coverage` (0..1) comes from the
 * weather. It draws after the sky and before everything else, never writes
 * depth, and costs one draw.
 */
export class Clouds implements System {
  readonly mesh: THREE.Mesh;
  private readonly u: {
    uSun: { value: THREE.Vector3 };
    uCoverage: { value: number };
    uSunColor: { value: THREE.Color };
    uTime: { value: number };
    uNight: { value: number };
  };

  constructor(steps: number) {
    this.u = { uSun: { value: new THREE.Vector3(0, 1, 0) }, uCoverage: { value: 0.4 }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uTime: world.uTime, uNight: world.uNight };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      transparent: true,
      depthWrite: false,
      // it sits on the far plane (xyww below), and is tested against the town: a transparent thing is drawn
      // after everything solid whatever its renderOrder, and untested an overcast sky lay over the trees
      side: THREE.BackSide,
      defines: { STEPS: Math.max(1, steps) },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun;
        uniform vec3 uSunColor;
        uniform float uCoverage;
        uniform float uTime;
        uniform float uNight;
        varying vec3 vDir;
        float h31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        float n3(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm(vec3 p) { return 0.5 * n3(p) + 0.25 * n3(p * 2.02) + 0.125 * n3(p * 4.03) + 0.0625 * n3(p * 8.1); }
        void main() {
          vec3 d = normalize(vDir);
          if (d.y < 0.01) discard;
          // the slab of cloud between 1.2 and 2.0 km, seen along this ray; the wind carries it east
          float t0 = 1200.0 / d.y, t1 = 2000.0 / d.y;
          float dens = 0.0;
          float light = 0.0;
          vec3 wind = vec3(uTime * 6.0, 0.0, uTime * 1.5);
          for (int i = 0; i < STEPS; i++) {
            float t = mix(t0, t1, (float(i) + 0.5) / float(STEPS));
            vec3 p = (d * t + wind) * 0.0012;
            float c = smoothstep(1.0 - uCoverage, 1.0 - uCoverage + 0.35, fbm(p));
            // light: a step toward the sun, less cloud there means a brighter edge
            float toward = smoothstep(1.0 - uCoverage, 1.0 - uCoverage + 0.35, fbm(p + uSun * 0.35));
            light += c * (1.0 - toward * 0.7);
            dens += c;
          }
          dens /= float(STEPS);
          light /= max(1e-3, dens * float(STEPS));
          float alpha = clamp(dens * 1.6, 0.0, 1.0) * smoothstep(0.01, 0.12, d.y);
          // cloud undersides are a neutral grey; the lit tops take the sun's colour, desaturated
          vec3 sunTint = mix(vec3(dot(uSunColor, vec3(0.333))), uSunColor, 0.5);
          vec3 lit = mix(vec3(0.5, 0.52, 0.55), sunTint, clamp(light, 0.0, 1.0));
          // silver lining toward the sun
          lit += uSunColor * pow(max(0.0, dot(d, uSun)), 12.0) * 0.6 * (1.0 - dens);
          lit = mix(lit, vec3(0.03, 0.04, 0.07), uNight * 0.92);
          gl_FragColor = vec4(lit, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(10_000, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.name = "clouds";
  }

  set(sunDir: THREE.Vector3, sunColor: THREE.Color, coverage: number) {
    this.u.uSun.value.copy(sunDir);
    this.u.uSunColor.value.copy(sunColor);
    this.u.uCoverage.value = coverage;
  }

  update() {}

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
