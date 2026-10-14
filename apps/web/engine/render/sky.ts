import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { clock } from "../core/clock";
import type { Quality } from "../core/quality";
import type { System } from "../core/system";
import type { Shadows } from "./shadows";
import { sunDirection, sunPosition, type SunPosition } from "./sun";
import { world } from "./uniforms";

/**
 * Sky, sun, moon, stars, fog — the light of 59° N.
 *
 * The sky is the Preetham scattering model pointed at the real Stockholm sun
 * for the clock's instant. By day the sun lights the city; below the horizon
 * the moon takes over, cold and dim, and the stars come out. The fog is the
 * aerial perspective: it takes the horizon's colour, so distance turns blue-grey
 * by day, gold at the golden hour, navy at night, and it thickens with the
 * weather (render/weather.ts). The environment map every PBR surface reflects
 * is prefiltered from the same sky, re-baked only when the sun has moved half
 * a degree or the weather has changed.
 *
 * `night` (0..1) is published to every material through `world.uNight`, which
 * is what turns the lit windows and the lamps on.
 */
const REBAKE_RAD = 0.5 * (Math.PI / 180);
/** half-width of the single shadow map (low preset): the islands and their quays */
const SHADOW_REACH = 400;

const FOG = {
  // the Preetham horizon's own haze, so sea and sky meet without a line
  day: new THREE.Color("#cfdfe8"),
  golden: new THREE.Color("#d8b48c"),
  blue: new THREE.Color("#46597a"),
  night: new THREE.Color("#0b1322"),
  overcast: new THREE.Color("#8e979e"),
};

export class SkySystem implements System {
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd4ff, 0x4a4238, 0.35);
  readonly position: SunPosition = { elevation: 0, azimuth: 0 };
  /** 0 by day, 1 at night */
  night = 0;
  /** 0 clear .. 1 overcast; set by the weather */
  overcast = 0;
  /** extra fog from the weather: mist, rain, snow */
  mist = 0;
  /** told each time the environment map is re-baked (the water holds its own reference) */
  onEnvironment: ((env: THREE.Texture) => void) | null = null;

  private readonly sky = new Sky();
  private readonly skyScene = new THREE.Scene();
  private readonly pmrem: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private readonly dir = new THREE.Vector3();
  private readonly lightDir = new THREE.Vector3();
  private readonly baked = new THREE.Vector3(0, -2, 0);
  private bakedOvercast = -1;
  private readonly warm = new THREE.Color("#ffb070");
  private readonly white = new THREE.Color("#fff6ea");
  private readonly moonColor = new THREE.Color("#8fa6c8");
  private readonly lightColor = new THREE.Color();
  private readonly fog = new THREE.FogExp2(0xaebfcc, 0.0006);
  private readonly stars: THREE.Points;
  private readonly moon: THREE.Mesh;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly quality: Quality,
    private readonly shadows: Shadows | null,
  ) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.sky.scale.setScalar(20_000);
    const u = this.sky.material.uniforms;
    u.turbidity!.value = 4;
    u.rayleigh!.value = 1.4;
    u.mieCoefficient!.value = 0.004;
    u.mieDirectionalG!.value = 0.82;
    scene.add(this.sky);
    scene.fog = this.fog;

    // one shadow map when there are no cascades (render/shadows.ts)
    const own = !shadows?.csm;
    this.sun.castShadow = quality.shadows && own;
    this.sun.shadow.mapSize.setScalar(quality.shadowMapSize);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -SHADOW_REACH;
    cam.right = cam.top = SHADOW_REACH;
    cam.near = 1;
    cam.far = 2400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    scene.add(this.sun, this.sun.target, this.hemi);

    // stars: a few thousand points on the far sky, seeded so the sky is the same every night
    const n = 2400;
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) {
      const y = rnd() * 0.95 + 0.05;
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - y * y);
      pos.set([Math.cos(a) * r * 15000, y * 15000, Math.sin(a) * r * 15000], i * 3);
      size[i] = 1 + Math.pow(rnd(), 6) * 3;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    sg.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    this.stars = new THREE.Points(
      sg,
      new THREE.ShaderMaterial({
        uniforms: { uNight: world.uNight },
        transparent: true,
        depthWrite: false,
        vertexShader: "attribute float aSize; void main() { gl_PointSize = aSize; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader:
          "uniform float uNight; void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vec3(0.9, 0.93, 1.0), uNight * (1.0 - d * 1.6)); }",
      }),
    );
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -2;
    scene.add(this.stars);

    this.moon = new THREE.Mesh(
      new THREE.CircleGeometry(260, 32),
      new THREE.MeshBasicMaterial({ color: "#e8ecf2", transparent: true, fog: false, depthWrite: false }),
    );
    this.moon.renderOrder = -1;
    scene.add(this.moon);
  }

  update() {
    sunPosition(clock.t, this.position);
    sunDirection(this.position, this.dir);
    const u = this.sky.material.uniforms;
    u.sunPosition!.value.copy(this.dir);
    // overcast: a hazier, flatter sky
    u.turbidity!.value = 4 + this.overcast * 8;
    u.rayleigh!.value = 1.4 - this.overcast * 0.9;

    const el = this.position.elevation;
    // Direct sun fades in over the first ~15° of elevation. Sky light lasts
    // longer: civil twilight (down to -6°) is still bright enough to read by,
    // and at 59° N in summer it barely ends at all.
    const day = THREE.MathUtils.smoothstep(el, -0.02, 0.26);
    const twilight = THREE.MathUtils.smoothstep(el, -0.2, 0.02);
    this.night = 1 - THREE.MathUtils.smoothstep(el, -0.16, 0.04);
    world.uNight.value = this.night;

    // by day the sun lights the city; at night the moon, opposite it and cold
    const moonUp = this.night > 0.5;
    if (moonUp) this.lightDir.set(-this.dir.x, Math.max(0.35, -this.dir.y), -this.dir.z).normalize();
    else this.lightDir.copy(this.dir);
    this.sun.position.copy(this.lightDir).multiplyScalar(900);
    const sunStrength = 3.2 * day * (1 - this.overcast * 0.72);
    // bright enough to read the town by: a full moon's cold light, a clear Nordic night
    const moonStrength = 1.1 * this.night;
    const strength = moonUp ? moonStrength : sunStrength;
    if (moonUp) this.lightColor.copy(this.moonColor);
    else this.lightColor.copy(this.warm).lerp(this.white, THREE.MathUtils.smoothstep(el, 0.02, 0.5));
    this.sun.color.copy(this.lightColor);
    this.sun.intensity = strength;
    this.sun.visible = strength > 0.01 && !this.shadows?.csm;
    this.hemi.intensity = 0.05 + 0.5 * twilight + 0.2 * day + this.overcast * 0.35 * day + 0.35 * this.night;
    this.hemi.color.set(moonUp ? "#5a6f96" : "#bfd4ff");
    this.shadows?.follow(this.lightDir, this.lightColor, strength, strength > 0.01);

    // the moon's disc and the stars
    this.moon.position.copy(this.lightDir).multiplyScalar(14_000);
    this.moon.lookAt(0, 0, 0);
    this.moon.visible = this.night > 0.3;
    (this.moon.material as THREE.MeshBasicMaterial).opacity = this.night * (1 - this.overcast);
    this.stars.visible = this.night > 0.05 && this.overcast < 0.9;

    // fog: the horizon's colour, thickening with the weather
    const golden = THREE.MathUtils.smoothstep(el, -0.02, 0.1) * (1 - THREE.MathUtils.smoothstep(el, 0.12, 0.35));
    this.fog.color
      .copy(FOG.day)
      .lerp(FOG.golden, golden)
      .lerp(FOG.blue, THREE.MathUtils.smoothstep(-el, 0.0, 0.1))
      .lerp(FOG.night, this.night * 0.9)
      .lerp(FOG.overcast, this.overcast * (1 - this.night) * 0.8);
    this.fog.density = 0.00028 + this.overcast * 0.0004 + this.mist * 0.0022;

    // a night the town can still be read in: the camera opens up as the light goes
    this.renderer.toneMappingExposure = 0.5 + this.night * 0.55;

    if (this.dir.angleTo(this.baked) > REBAKE_RAD || Math.abs(this.overcast - this.bakedOvercast) > 0.05) this.rebake();
  }

  private rebake() {
    this.baked.copy(this.dir);
    this.bakedOvercast = this.overcast;
    this.skyScene.add(this.sky);
    const next = this.pmrem.fromScene(this.skyScene, 0, 0.1, 30_000, { size: this.quality.envSize });
    this.scene.add(this.sky);
    this.envTarget?.dispose();
    this.envTarget = next;
    this.scene.environment = next.texture;
    this.onEnvironment?.(next.texture);
    // the Preetham sky is near-black below the horizon, so its env map needs lifting through twilight
    const el = this.position.elevation;
    this.scene.environmentIntensity = (0.45 + 2.4 * (1 - THREE.MathUtils.smoothstep(el, -0.1, 0.2))) * (1 - this.night * 0.45);
  }

  dispose() {
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.stars.geometry.dispose();
    (this.stars.material as THREE.Material).dispose();
    this.moon.geometry.dispose();
    (this.moon.material as THREE.Material).dispose();
  }
}
