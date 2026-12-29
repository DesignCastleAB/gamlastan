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
 * The Preetham model goes black the moment the sun is down, so a dome is laid
 * over it (`DOME`): orange to violet at dusk, the blue hour, and then a night
 * that is blue-grey at the horizon over navy, never black. It is in the sky's
 * own shader, so the environment map baked from it carries the same light
 * down onto every unlit wall.
 *
 * Two switches go out to every material through `world`: `uLamp` (the street
 * lights come on at civil dusk, over about two degrees of sun) and `uNight`
 * (the windows, the stars and the moon follow a little later). The exposure is
 * a fixed curve of the sun's elevation — never auto-exposure, which flickers.
 */
const REBAKE_RAD = 0.5 * (Math.PI / 180);
/** half-width of the single shadow map (low preset): the islands and their quays */
const SHADOW_REACH = 400;

const FOG = {
  // the Preetham horizon's own haze, so sea and sky meet without a line
  day: new THREE.Color("#cfdfe8"),
  golden: new THREE.Color("#d8b48c"),
  blue: new THREE.Color("#46597a"),
  // the night dome's horizon, so distance fades into the sky and not into black
  night: new THREE.Color("#232c45"),
  overcast: new THREE.Color("#8e979e"),
};

/** how much of the exposure a high midsummer sun takes away */
const NOON_STOP = 0.12;

/** The dome over the Preetham sky after sunset: horizon and zenith, at dusk, in the blue hour, and at night. */
const DOME = {
  dusk: { horizon: new THREE.Color("#ff9a55"), zenith: new THREE.Color("#3e3a72") },
  blue: { horizon: new THREE.Color("#5c6c9c"), zenith: new THREE.Color("#161e40") },
  night: { horizon: new THREE.Color("#2c3552"), zenith: new THREE.Color("#0d1328") },
};

export class SkySystem implements System {
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd4ff, 0x4a4238, 0.35);
  readonly position: SunPosition = { elevation: 0, azimuth: 0 };
  /** 0 by day, 1 at night */
  night = 0;
  /** 0 by day, 1 once the street lights are on */
  lamps = 0;
  /** 0 clear .. 1 overcast; set by the weather */
  overcast = 0;
  /** extra fog from the weather: mist, rain, snow */
  mist = 0;
  /** 0..1: how much of the golden hour it is */
  golden = 0;
  /** the way to the light that shines now, the sun or the moon, for the lit air (render/volumetric.ts) */
  get lightDirection(): THREE.Vector3 {
    return this.lightDir;
  }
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
  private readonly moonColor = new THREE.Color("#9fb2d2");
  private readonly lightColor = new THREE.Color();
  private readonly domeHorizon = new THREE.Color();
  private readonly domeZenith = new THREE.Color();
  private readonly domeUniforms = { uDome: { value: 0 }, uDomeHorizon: { value: this.domeHorizon }, uDomeZenith: { value: this.domeZenith } };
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
    // the dome: laid over the scattering model's own colour, by how far the sun is down (`update`)
    Object.assign(u, this.domeUniforms);
    this.sky.material.fragmentShader = this.sky.material.fragmentShader
      .replace("varying vec3 vWorldPosition;", "varying vec3 vWorldPosition;\nuniform float uDome;\nuniform vec3 uDomeHorizon;\nuniform vec3 uDomeZenith;")
      .replace(
        "gl_FragColor = vec4( texColor, 1.0 );",
        "{ vec3 dome = mix(uDomeHorizon, uDomeZenith, pow(clamp(direction.y, 0.0, 1.0), 0.55)); texColor = mix(texColor, dome, uDome); }\n\t\t\tgl_FragColor = vec4( texColor, 1.0 );",
      );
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
      // over white, so the bloom gives it a halo
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 1.75, 1.9), transparent: true, fog: false, depthWrite: false }),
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
    // the street lights come on through civil dusk (sun -2° to -6°), as Stockholm's do; the windows,
    // the stars and the moon follow through nautical twilight
    this.lamps = 1 - THREE.MathUtils.smoothstep(el, -0.1, -0.03);
    this.night = 1 - THREE.MathUtils.smoothstep(el, -0.2, -0.07);
    world.uNight.value = this.night;
    world.uLamp.value = this.lamps;

    // by day the sun lights the city; at night the moon, opposite it and cold, fading in from nothing
    // the moment it takes over so the light never jumps
    const moonUp = this.night > 0.5;
    if (moonUp) this.lightDir.set(-this.dir.x, Math.max(0.35, -this.dir.y), -this.dir.z).normalize();
    else this.lightDir.copy(this.dir);
    this.sun.position.copy(this.lightDir).multiplyScalar(900);
    // an overcast day keeps a quarter of its sun: soft shadows, the light flat but not dim (the sky makes it up)
    const sunStrength = 5.4 * day * (1 - this.overcast * 0.75);
    // a full moon's cold light, a clear Nordic night: enough to shape the roofs and the squares, not to flood
    // them — the town is read by the sky's glow (the dome, hemi) and its own lamps and windows
    const moonStrength = 0.4 * THREE.MathUtils.smoothstep(this.night, 0.5, 1);
    const strength = moonUp ? moonStrength : sunStrength;
    if (moonUp) this.lightColor.copy(this.moonColor);
    else this.lightColor.copy(this.warm).lerp(this.white, THREE.MathUtils.smoothstep(el, 0.02, 0.5));
    this.sun.color.copy(this.lightColor);
    this.sun.intensity = strength;
    this.sun.visible = strength > 0.01 && !this.shadows?.csm;
    // the sky's own light: what keeps a shaded alley readable by day and an unlit wall readable at night
    this.hemi.intensity = 0.12 + 0.5 * twilight + 0.35 * day + this.overcast * 0.6 * day + 0.5 * this.night;
    this.hemi.color.set(moonUp ? "#6b7ea8" : "#bfd4ff");
    this.hemi.groundColor.set(moonUp ? "#3a332c" : "#4a4238");
    this.shadows?.follow(this.lightDir, this.lightColor, strength, strength > 0.01);

    // the dome over the scattering model: in from 3° up, dusk → the blue hour → night as the sun goes down
    const blueHour = THREE.MathUtils.smoothstep(-el, 0.03, 0.11);
    const deepNight = THREE.MathUtils.smoothstep(-el, 0.1, 0.2);
    this.domeHorizon.copy(DOME.dusk.horizon).lerp(DOME.blue.horizon, blueHour).lerp(DOME.night.horizon, deepNight);
    this.domeZenith.copy(DOME.dusk.zenith).lerp(DOME.blue.zenith, blueHour).lerp(DOME.night.zenith, deepNight);
    // overcast: the dome greys and darkens, lit from below by the town
    const grey = this.overcast * 0.6;
    this.domeHorizon.lerp(FOG.overcast, grey * 0.35).multiplyScalar(1 - grey * 0.4);
    this.domeZenith.lerp(FOG.overcast, grey * 0.2).multiplyScalar(1 - grey * 0.5);
    // the sunset's own glow is kept through the first degrees under the horizon
    this.domeUniforms.uDome.value = 0.8 * (1 - THREE.MathUtils.smoothstep(el, -0.03, 0.05)) + 0.2 * THREE.MathUtils.smoothstep(-el, 0.08, 0.16);

    // the moon's disc and the stars
    this.moon.position.copy(this.lightDir).multiplyScalar(14_000);
    this.moon.lookAt(0, 0, 0);
    this.moon.visible = this.night > 0.5;
    (this.moon.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.smoothstep(this.night, 0.5, 1) * (1 - this.overcast);
    this.stars.visible = this.night > 0.05 && this.overcast < 0.9;

    // fog: the horizon's colour, thickening with the weather
    const golden = THREE.MathUtils.smoothstep(el, -0.02, 0.1) * (1 - THREE.MathUtils.smoothstep(el, 0.12, 0.35));
    this.golden = golden;
    this.fog.color
      .copy(FOG.day)
      .lerp(FOG.golden, golden)
      .lerp(FOG.blue, THREE.MathUtils.smoothstep(-el, 0.0, 0.1))
      .lerp(FOG.night, this.night * 0.9)
      .lerp(FOG.overcast, this.overcast * (1 - this.night) * 0.8);
    this.fog.density = 0.00028 + this.overcast * 0.0004 + this.mist * 0.0022;

    // a fixed curve of the sun's height, never auto-exposure: a bright noon, and the camera opening up through
    // the dusk so the lamps' pools and the lit windows carry the night (the post chain doubles it, render/pipeline.ts)
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(0.68, 0.95, 1 - THREE.MathUtils.smoothstep(el, -0.12, 0.02));
    // and stopping down as the sun climbs: a midsummer noon has several times a December one's light, and would burn the
    // plaster and the paving out
    this.renderer.toneMappingExposure *= 1 - NOON_STOP * THREE.MathUtils.smoothstep(el, 0.12, 0.75) * (1 - 0.35 * this.overcast);

    if (this.dir.angleTo(this.baked) > REBAKE_RAD || Math.abs(this.overcast - this.bakedOvercast) > 0.05) this.rebake();
  }

  private rebake() {
    this.baked.copy(this.dir);
    this.bakedOvercast = this.overcast;
    this.skyScene.add(this.sky);
    // without the sun's disc: it is thousands of times the sky's brightness, and baked in it lit the town from
    // every reflection with no shadow anywhere, drowning the real sun (the directional light)
    const disc = this.sky.material.uniforms.showSunDisc;
    if (disc) disc.value = 0;
    const next = this.pmrem.fromScene(this.skyScene, 0, 0.1, 30_000, { size: this.quality.envSize });
    if (disc) disc.value = 1;
    this.scene.add(this.sky);
    this.envTarget?.dispose();
    this.envTarget = next;
    this.scene.environment = next.texture;
    this.onEnvironment?.(next.texture);
    // the sky's light on every surface: strong enough by day that a shaded alley is not mud, lifted through
    // twilight when the scattering model dims faster than the real sky, and carried at night by the dome
    const el = this.position.elevation;
    this.scene.environmentIntensity = (0.45 + 1.15 * (1 - THREE.MathUtils.smoothstep(el, -0.12, 0.15))) * (1 - this.night * 0.25);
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
