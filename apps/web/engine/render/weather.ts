import * as THREE from "three";
import { clock } from "../core/clock";
import type { Quality } from "../core/quality";
import type { System } from "../core/system";
import type { Clouds } from "./clouds";
import type { SkySystem } from "./sky";
import { world } from "./uniforms";

/**
 * Baltic weather.
 *
 * Sun, moon, stars and clouds follow the clock; the snow comes the last week
 * of the year. So:
 *   - a shared day and six-hour period determine cloud and rain;
 *   - from 25 to 31 December it snows;
 *   - showers are more likely on overcast days.
 * `?weather=clear|overcast|rain|snow` overrides all of it.
 *
 * Rain is streaks falling round the camera and a wetness that darkens stone
 * and gathers puddles (materials/surfaces.ts); snow is flakes and a cover on
 * everything that faces the sky. Both ease in and out rather than switch.
 */
export type WeatherKind = "clear" | "overcast" | "rain" | "snow";

const COUNT = 6000;

function dayHash(t: number): number {
  const d = Math.floor(t / 86_400_000);
  let h = (d * 2654435761) >>> 0;
  h ^= h >>> 13;
  return (h % 1000) / 1000;
}

export function forecast(t: number, festiveWeek: boolean): WeatherKind {
  if (festiveWeek) return "snow";
  const overcast = dayHash(t) > 0.62;
  const period = dayHash(t * 4 + 17 * 86_400_000);
  return period < (overcast ? 0.32 : 0.08) ? "rain" : overcast ? "overcast" : "clear";
}

export class Weather implements System {
  kind: WeatherKind = "clear";
  private forced: WeatherKind | null;
  private wet = 0;
  private snow = 0;
  private readonly fall: THREE.Points;
  private readonly fallU = { uKind: { value: 0 }, uAmount: { value: 0 }, uTime: world.uTime, uCam: { value: new THREE.Vector3() } };
  private readonly sunDir = new THREE.Vector3();
  private readonly sunColor = new THREE.Color();

  constructor(
    private readonly sky: SkySystem,
    private readonly clouds: Clouds | null,
    private readonly camera: THREE.Camera,
    private readonly q: Quality,
    search: string,
  ) {
    const w = new URLSearchParams(search).get("weather");
    this.forced = w === "clear" || w === "overcast" || w === "rain" || w === "snow" ? w : null;

    // rain and snow: points in a 120 m box that follows the camera, falling on the GPU
    const pos = new Float32Array(COUNT * 3);
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < COUNT; i++) pos.set([rnd() * 120 - 60, rnd() * 60, rnd() * 120 - 60], i * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.fall = new THREE.Points(
      g,
      new THREE.ShaderMaterial({
        uniforms: this.fallU,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          uniform float uKind; // 0 rain, 1 snow
          uniform float uTime;
          uniform vec3 uCam;
          varying float vA;
          void main() {
            float speed = uKind > 0.5 ? 1.2 : 11.0;
            vec3 p = position;
            p.y = mod(p.y - uTime * speed, 60.0);
            if (uKind > 0.5) p.x += sin(uTime * 0.7 + position.z) * 1.5;
            // wrap the box round the camera, so it never runs out
            vec3 w = uCam + mod(p - uCam + vec3(60.0, 0.0, 60.0), vec3(120.0, 60.0, 120.0)) - vec3(60.0, 20.0, 60.0);
            w.y = uCam.y - 20.0 + p.y;
            vec4 mv = modelViewMatrix * vec4(w, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = (uKind > 0.5 ? 70.0 : 45.0) / -mv.z;
            vA = smoothstep(90.0, 10.0, -mv.z);
          }`,
        fragmentShader: /* glsl */ `
          uniform float uKind;
          uniform float uAmount;
          varying float vA;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float a = uKind > 0.5 ? 1.0 - smoothstep(0.2, 0.5, length(c)) : (1.0 - smoothstep(0.0, 0.08, abs(c.x))) * (1.0 - smoothstep(0.3, 0.5, abs(c.y)));
            if (a < 0.02) discard;
            gl_FragColor = vec4(uKind > 0.5 ? vec3(0.95) : vec3(0.7, 0.75, 0.8), a * vA * uAmount * (uKind > 0.5 ? 0.9 : 0.45));
          }`,
      }),
    );
    this.fall.frustumCulled = false;
    this.fall.visible = false;
    this.fall.name = "precipitation";
  }

  get object() {
    return this.fall;
  }

  /** Force a weather (the HUD), or null to let the day decide. */
  set(kind: WeatherKind | null) {
    this.forced = kind;
  }

  private day = -1;
  private started = false;
  private lastWeek = false;

  update(dtMs: number) {
    const t = clock.t;
    const day = Math.floor(t / 86_400_000);
    if (day !== this.day) {
      // once a day, not once a frame
      this.day = day;
      const d = new Date(t);
      this.lastWeek = d.getUTCMonth() === 11 && d.getUTCDate() >= 25;
    }
    const lastWeek = this.lastWeek;
    const h = dayHash(t);
    this.kind = this.forced ?? forecast(t, lastWeek);

    // weather eases in and out; but the first frame starts where it is, so a
    // snapshot of a snowy day is snowy and not the first minute of a flurry
    const ease = this.started ? Math.min(1, dtMs / 4000) : 1;
    this.started = true;
    const raining = this.kind === "rain" && this.q.rain;
    const snowing = this.kind === "snow";
    this.wet += ((raining ? 1 : 0) - this.wet) * ease;
    this.snow += ((snowing ? 1 : 0) - this.snow) * (this.started ? ease * 0.5 : 1);
    world.uWet.value = this.wet;
    world.uSnow.value = this.snow;
    world.uWind.value = this.kind === "rain" ? 0.9 : this.kind === "overcast" ? 0.6 : 0.35;

    const overcast = this.kind === "clear" ? 0.1 + h * 0.2 : this.kind === "overcast" ? 0.75 : 0.95;
    this.sky.overcast += (overcast - this.sky.overcast) * ease;
    this.sky.mist += ((raining ? 0.5 : snowing ? 0.4 : 0) - this.sky.mist) * ease;

    this.sunDir.copy(this.sky.sun.position).normalize();
    this.sunColor.copy(this.sky.sun.color).multiplyScalar(0.6 + 0.4 * (1 - this.sky.overcast));
    this.clouds?.set(this.sunDir, this.sunColor, 0.25 + this.sky.overcast * 0.7);

    this.fall.visible = raining || snowing;
    this.fallU.uKind.value = snowing ? 1 : 0;
    this.fallU.uAmount.value = snowing ? this.snow : this.wet;
    this.camera.getWorldPosition(this.fallU.uCam.value);
  }

  dispose() {
    this.fall.geometry.dispose();
    (this.fall.material as THREE.Material).dispose();
  }
}
