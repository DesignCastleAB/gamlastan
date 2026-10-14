import * as THREE from "three";

/**
 * A marked house's colour, seen from the air.
 *
 * A flag on a house's wall is the size a real one is — a metre and a half —
 * which reads from the street and is a speck from the map views. So over each
 * marked house, once the camera is well up, a pennant on a short staff stands
 * on the roof in its colour, grown with the camera's distance so it
 * keeps about the same size on screen. From the street it is not there at all:
 * it rises between PENNANT.near and PENNANT.far metres out.
 *
 * One instanced mesh, unlit so the colour reads true at any hour; each frame
 * only the instances' matrices move, turned to face the camera.
 */
export const PENNANT = {
  /** metres from the camera: nothing nearer than this, full size past `far` */
  near: 110,
  far: 240,
  /** its height as a share of its distance from the camera (35° lens: ~5% of the screen) */
  size: 0.03,
  /** a landmark flies one larger */
  seat: 1.6,
} as const;

export interface PennantSpot {
  x: number;
  z: number;
  /** the roof's top, where the staff stands */
  y: number;
  colour: THREE.Color;
  seat: boolean;
}

const MAX = 160;
const STAFF = new THREE.Color(0.22, 0.2, 0.18);

export class Pennants {
  readonly mesh: THREE.InstancedMesh;
  private spots: PennantSpot[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor() {
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false });
    mat.name = "city-pennant";
    this.mesh = new THREE.InstancedMesh(pennantGeometry(), mat, MAX);
    this.mesh.name = "gamla-stan:pennants";
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    // every instance has a colour from the start, so the shader is compiled with them
    for (let i = 0; i < MAX; i++) this.mesh.setColorAt(i, STAFF);
  }

  set(spots: PennantSpot[]) {
    this.spots = spots.slice(0, MAX);
  }

  /** Size and turn them for this camera. */
  update(camera: THREE.Camera) {
    const cam = camera.position;
    let n = 0;
    for (const s of this.spots) {
      const d = Math.hypot(cam.x - s.x, cam.y - s.y, cam.z - s.z);
      const rise = THREE.MathUtils.smoothstep(d, PENNANT.near, PENNANT.far);
      if (rise <= 0.001) continue;
      const h = d * PENNANT.size * rise * (s.seat ? PENNANT.seat : 1);
      this.q.setFromAxisAngle(this.up, Math.atan2(cam.x - s.x, cam.z - s.z));
      this.m.compose(this.p.set(s.x, s.y, s.z), this.q, this.s.set(h, h, h));
      this.mesh.setMatrixAt(n, this.m);
      // the colour follows its spot: the ones nearer than `near` are skipped, and the rest close up
      this.mesh.setColorAt(n, s.colour);
      n++;
    }
    if (n || this.mesh.count) {
      this.mesh.count = n;
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}

/**
 * A unit-high staff with a swallow-tailed pennant off its top, in the XY plane:
 * the staff dark (its vertex colour barely takes the tint), the cloth white
 * (it takes the house's colour whole).
 */
function pennantGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const quad = (ax: number, ay: number, bx: number, by: number, c: number) => {
    pos.push(ax, ay, 0, bx, ay, 0, bx, by, 0, ax, ay, 0, bx, by, 0, ax, by, 0);
    for (let i = 0; i < 6; i++) col.push(c, c, c);
  };
  const tri = (a: [number, number], b: [number, number], c: [number, number], k: number) => {
    pos.push(a[0], a[1], 0, b[0], b[1], 0, c[0], c[1], 0);
    for (let i = 0; i < 3; i++) col.push(k, k, k);
  };
  // the staff, and a ball on it
  quad(-0.018, 0, 0.018, 1, 0.25);
  quad(-0.04, 1, 0.04, 1.06, 0.9);
  // the cloth: from the staff's top down 0.42, out 0.9, a notch cut into the fly
  const top = 0.98;
  const foot = 0.56;
  const mid = (top + foot) / 2;
  tri([0.018, top], [0.018, foot], [0.42, mid], 1);
  tri([0.018, top], [0.42, mid], [0.9, top - 0.02], 1);
  tri([0.018, foot], [0.9, foot + 0.02], [0.42, mid], 1);
  tri([0.42, mid], [0.9, top - 0.02], [0.68, mid], 1);
  tri([0.42, mid], [0.68, mid], [0.9, foot + 0.02], 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return g;
}
