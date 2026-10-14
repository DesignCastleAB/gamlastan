import * as THREE from "three";

/**
 * What a sliding tyre leaves behind (actors/car.ts): black marks on the road
 * and a puff of smoke.
 *
 * Both are pools, one draw call each, allocated once and written in place:
 *
 * - `SkidMarks`: a ribbon of quads laid on the road under each rear wheel
 *   while it slides, `MARKS` of them at most, reused oldest first. Each quad
 *   joins the wheel's last edge to its new one, so a slide draws an unbroken
 *   stripe; each fades out over the last few seconds of its `MARK_LIFE`. Plain
 *   unlit dark rubber, drawn over the setts and the asphalt alike.
 * - `TyreSmoke`: `PUFFS` soft round points, each born at a wheel's contact
 *   patch with a little of the car's speed, rising, swelling and thinning out
 *   over a second or two. A point sprite is enough for smoke: it is round from
 *   every side and costs one vertex.
 *
 * Neither allocates per frame.
 */
const MARKS = 480;
/** seconds a mark lies on the road, the last FADE of them fading */
const MARK_LIFE = 24;
const FADE = 6;
/** a mark's half width: a 911's rear tyre is 305 mm */
const HALF_TREAD = 0.14;
/** a new quad once the wheel has moved this far, metres */
const MARK_STEP = 0.35;

const PUFFS = 256;

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly born = new Float32Array(MARKS).fill(-1e9);
  private readonly strength = new Float32Array(MARKS);
  private next = 0;
  private live = 0;
  private time = 0;
  /** per wheel: the last edge laid, and whether the stripe is unbroken */
  private readonly last: { lx: number; lz: number; rx: number; rz: number; cx: number; cz: number; y: number; on: boolean }[] = [];

  constructor(wheels: number) {
    for (let i = 0; i < wheels; i++) this.last.push({ lx: 0, lz: 0, rx: 0, rz: 0, cx: 0, cz: 0, y: 0, on: false });
    this.pos = new Float32Array(MARKS * 4 * 3);
    this.col = new Float32Array(MARKS * 4 * 4);
    const idx = new Uint16Array(MARKS * 6);
    for (let q = 0; q < MARKS; q++) idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("color", new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.MeshBasicMaterial({
      color: 0x0b0b0c,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      // over the drawn road, never through it
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.name = "skid-marks";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** The stripe under wheel `i` ends here (it gripped again, or left the ground). */
  lift(i: number) {
    this.last[i]!.on = false;
  }

  /**
   * Wheel `i` slides at (x, y, z) — y the road's drawn surface — with the car's
   * right at (sx, sz), leaving rubber as dark as `strength` (0..1).
   */
  lay(i: number, x: number, y: number, z: number, sx: number, sz: number, strength: number) {
    const l = this.last[i]!;
    const lx = x - sx * HALF_TREAD;
    const lz = z - sz * HALF_TREAD;
    const rx = x + sx * HALF_TREAD;
    const rz = z + sz * HALF_TREAD;
    if (!l.on) {
      Object.assign(l, { lx, lz, rx, rz, cx: x, cz: z, y, on: true });
      return;
    }
    const d = Math.hypot(x - l.cx, z - l.cz);
    if (d < MARK_STEP) return;
    // a jump (a reset, a teleport) starts a new stripe rather than drawing across the town
    if (d > 3) {
      Object.assign(l, { lx, lz, rx, rz, cx: x, cz: z, y, on: true });
      return;
    }
    const q = this.next;
    this.next = (this.next + 1) % MARKS;
    const p = this.pos;
    const o = q * 12;
    p[o] = l.lx;
    p[o + 1] = l.y;
    p[o + 2] = l.lz;
    p[o + 3] = l.rx;
    p[o + 4] = l.y;
    p[o + 5] = l.rz;
    p[o + 6] = rx;
    p[o + 7] = y;
    p[o + 8] = rz;
    p[o + 9] = lx;
    p[o + 10] = y;
    p[o + 11] = lz;
    this.born[q] = this.time;
    this.strength[q] = strength;
    Object.assign(l, { lx, lz, rx, rz, cx: x, cz: z, y });
    const attr = this.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.live = MARKS;
  }

  update(dt: number) {
    this.time += dt;
    if (!this.live) return;
    // every quad's alpha from its age; once all have faded there is nothing to upload
    let any = false;
    const c = this.col;
    for (let q = 0; q < MARKS; q++) {
      const age = this.time - this.born[q]!;
      const a = age >= MARK_LIFE ? 0 : this.strength[q]! * Math.min(1, (MARK_LIFE - age) / FADE);
      if (a > 0) any = true;
      const o = q * 16;
      for (let v = 0; v < 4; v++) {
        c[o + v * 4] = 1;
        c[o + v * 4 + 1] = 1;
        c[o + v * 4 + 2] = 1;
        c[o + v * 4 + 3] = a;
      }
    }
    (this.mesh.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    if (!any) this.live = 0;
  }

  /** marks still on the road, for the capture scripts */
  get count() {
    let n = 0;
    for (let q = 0; q < MARKS; q++) if (this.time - this.born[q]! < MARK_LIFE) n++;
    return n;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

const SMOKE_VERTEX = /* glsl */ `
attribute float aAge;
attribute float aSize;
uniform float uScale;
varying float vAge;
varying float vNear;
void main() {
  vAge = aAge;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  // dead puffs are drawn at no size
  float alive = step(0.0, aAge) * step(aAge, 1.0);
  // a puff right at the lens would fill the screen: capped, and faded out as it nears (vNear)
  gl_PointSize = min(alive * aSize * (0.5 + 1.8 * aAge) * uScale / max(-mv.z, 0.1), 170.0);
  vNear = smoothstep(1.0, 3.5, -mv.z);
}
`;

const SMOKE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
varying float vAge;
varying float vNear;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d) * 4.0;
  if (r2 > 1.0) discard;
  float age = clamp(vAge, 0.0, 1.0);
  float a = (1.0 - r2) * (1.0 - r2) * pow(1.0 - age, 1.6) * 0.85 * smoothstep(0.0, 0.06, age) * vNear;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

export class TyreSmoke {
  readonly points: THREE.Points;
  private readonly pos = new Float32Array(PUFFS * 3);
  private readonly vel = new Float32Array(PUFFS * 3);
  private readonly age = new Float32Array(PUFFS).fill(2);
  private readonly life = new Float32Array(PUFFS).fill(1);
  private readonly size = new Float32Array(PUFFS);
  private readonly material: THREE.ShaderMaterial;
  private next = 0;
  private live = 0;
  /** fractional puffs owed per wheel, so the rate holds at any frame rate */
  private readonly owed: number[] = [];

  constructor(wheels: number) {
    for (let i = 0; i < wheels; i++) this.owed.push(0);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAge", new THREE.BufferAttribute(this.age, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERTEX,
      fragmentShader: SMOKE_FRAGMENT,
      uniforms: { uScale: { value: 500 }, uColor: { value: new THREE.Color(0.8, 0.8, 0.8) } },
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.name = "tyre-smoke";
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
  }

  /**
   * Wheel `i` smokes at (x, y, z) for `dt` seconds at `rate` (0..1), the car
   * moving at (vx, vz): a puff keeps a little of that speed.
   */
  emit(i: number, dt: number, rate: number, x: number, y: number, z: number, vx: number, vz: number) {
    this.owed[i]! += dt * rate * 32;
    while (this.owed[i]! >= 1) {
      this.owed[i]! -= 1;
      const p = this.next;
      this.next = (this.next + 1) % PUFFS;
      const j = Math.random;
      this.pos[p * 3] = x + (j() - 0.5) * 0.3;
      this.pos[p * 3 + 1] = y + 0.12;
      this.pos[p * 3 + 2] = z + (j() - 0.5) * 0.3;
      this.vel[p * 3] = vx * 0.2 + (j() - 0.5) * 1.6;
      this.vel[p * 3 + 1] = 0.7 + j() * 0.9;
      this.vel[p * 3 + 2] = vz * 0.2 + (j() - 0.5) * 1.6;
      this.age[p] = 0;
      this.life[p] = 1.8 + j() * 1.4;
      this.size[p] = (1.1 + j() * 0.8) * (0.6 + 0.4 * rate);
      this.live = PUFFS;
    }
  }

  /** Age and move every puff; `scale` is the viewport's pixels per unit of tan(fov/2)-normalised size. */
  update(dt: number, camera: THREE.PerspectiveCamera, heightPx: number, night: number) {
    this.material.uniforms.uScale!.value = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    // lit by the day, a pale grey in the lamps' glow at night
    const c = 0.9 * (1 - 0.85 * night);
    (this.material.uniforms.uColor!.value as THREE.Color).setRGB(c, c, c * 1.02);
    if (!this.live) return;
    let any = false;
    const drag = Math.exp(-1.6 * dt);
    for (let p = 0; p < PUFFS; p++) {
      if (this.age[p]! > 1) continue;
      any = true;
      this.age[p]! += dt / this.life[p]!;
      this.vel[p * 3]! *= drag;
      this.vel[p * 3 + 2]! *= drag;
      this.vel[p * 3 + 1]! *= Math.exp(-0.5 * dt);
      this.pos[p * 3]! += this.vel[p * 3]! * dt;
      this.pos[p * 3 + 1]! += this.vel[p * 3 + 1]! * dt;
      this.pos[p * 3 + 2]! += this.vel[p * 3 + 2]! * dt;
    }
    const g = this.points.geometry;
    g.getAttribute("position").needsUpdate = true;
    g.getAttribute("aAge").needsUpdate = true;
    g.getAttribute("aSize").needsUpdate = true;
    if (!any) this.live = 0;
  }

  /** puffs in the air now, for the capture scripts */
  get count() {
    let n = 0;
    for (let p = 0; p < PUFFS; p++) if (this.age[p]! <= 1) n++;
    return n;
  }

  dispose() {
    this.points.geometry.dispose();
    this.material.dispose();
    this.points.removeFromParent();
  }
}
