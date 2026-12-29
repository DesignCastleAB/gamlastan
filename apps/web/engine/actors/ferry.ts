import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { clock } from "../core/clock";
import { world } from "../render/uniforms";
import type { System } from "../core/system";

/** A scenic circuit on Saltsjön. The western leg passes Skeppsbron heading south. */
export function ferryPose(seconds: number, out: THREE.Vector4) {
  const a = seconds * 0.023 - 0.20;
  const dx = 132 * Math.sin(a), dz = 210 * Math.cos(a);
  const length = Math.hypot(dx, dz);
  return out.set(505 - 132 * Math.cos(a), 210 * Math.sin(a), dx / length, dz / length);
}

const ivory = "#fff5db", keel = "#132b37", brass = "#c99847", stripe = "#166069";
const waves = [[95, 38, 0.26], [70, 26, 0.14], [118, 44, 0.18], [84, 30, 0.09]] as const;

/** A small passenger launch in two draws. The wheelhouse and saloon light up at dusk. */
export class Ferry implements System {
  readonly root = new THREE.Group();
  readonly pose = new THREE.Vector4();
  private seconds = 0;
  private readonly paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.57 });
  private readonly glass = new THREE.MeshStandardMaterial({ color: "#243e4b", roughness: 0.22, emissive: "#ffbc61" });

  constructor(private readonly waveCount: number, prepare: (m: THREE.Material) => void, private readonly preview = false) {
    this.root.name = "Skeppsbron ferry";
    const parts: THREE.BufferGeometry[] = [], windows: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, color: string) => {
      if (color === "glass") { windows.push(g); return; }
      const c = new THREE.Color(color);
      const n = g.getAttribute("position").count;
      const rgb = new THREE.BufferAttribute(new Float32Array(3 * n), 3);
      for (let i = 0; i < n; i++) rgb.setXYZ(i, c.r, c.g, c.b);
      g.setAttribute("color", rgb);
      parts.push(g);
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string) =>
      put(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
    const tube = (r: number, h: number, x: number, y: number, z: number, color: string) =>
      put(new THREE.CylinderGeometry(r, r, h, 12).translate(x, y, z), color);

    // Vary the beam towards both ends, lifting the foredeck at the bow.
    for (const [bottom, top, color] of [[-1.6, 0.62, keel], [0.62, 0.78, brass], [0.78, 1.48, ivory], [1.48, 1.61, stripe]] as const) {
      const hull = new THREE.BoxGeometry(5.2, top - bottom, 22, 1, 1, 22).translate(0, (top + bottom) / 2, 0);
      const points = hull.getAttribute("position");
      for (let i = 0; i < points.count; i++) {
        const z = points.getZ(i), y = points.getY(i);
        const bow = Math.max(0, (z - 5) / 6), stern = Math.max(0, (-z - 7) / 4);
        const width = (1 - 0.98 * bow ** 2 - 0.44 * stern ** 2) * (1 + Math.min(y, 0) * 0.18);
        points.setXYZ(i, points.getX(i) * width, y + 0.44 * bow ** 2, z);
      }
      hull.computeVertexNormals();
      put(hull, color);
    }
    box(4.5, 2.45, 14.8, 0, 2.8, -0.75, ivory);
    box(4.9, 0.19, 15.4, 0, 4.1, -0.75, stripe);
    box(4.95, 0.08, 15.45, 0, 4.23, -0.75, ivory);
    box(3.75, 1.87, 3.75, 0, 5.2, 3.8, ivory);
    box(4.15, 0.18, 4.1, 0, 6.2, 3.8, stripe);
    for (let i = -1; i <= 1; i++) {
      box(1, 0.95, 3.79, i * 1.13, 5.44, 3.8, "glass");
      box(1.16, 1.15, 14.84, i * 1.35, 3.04, -0.75, "glass");
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 10; i++) {
        const z = i * 1.44 - 7.2;
        box(0.06, 1.28, 1.15, side * 2.25, 3.02, z, "glass");
        box(0.08, 0.055, 1.16, side * 2.27, 3.43, z, keel);
        if (i % 3 === 0) box(0.075, 0.81, 0.34, side * 2.26, 2.85, z - 0.39, brass);
      }
      box(0.08, 0.09, 14.85, side * 2.27, 2.28, -0.75, stripe);
      for (let i = 0; i < 3; i++) box(0.06, 0.96, 1, side * 1.88, 5.44, i * 1.15 + 2.65, "glass");
      for (let i = 0; i < 9; i++) tube(0.035, 0.96, side * 2.2, 4.74, -7.8 + i * 1.44, ivory);
      for (const y of [4.71, 5.2]) box(0.065, 0.065, 11.6, side * 2.2, y, -2.05, y > 5 ? brass : ivory);
      for (const z of [-5.3, 0.6]) put(new THREE.TorusGeometry(0.35, 0.1, 6, 24).rotateY(Math.PI / 2).translate(side * 2.26, 4.8, z), "#eb502a");
      for (const z of [-7, -3, 1, 5]) tube(0.17, 0.92, side * 2.63, 1.22, z, keel);
    }
    tube(0.64, 2.5, 0, 5.48, -2.25, brass);
    tube(0.67, 0.64, 0, 6.67, -2.25, keel);
    tube(0.09, 3.05, 0, 7.8, 3.2, ivory);
    box(2.5, 0.09, 0.09, 0, 8.16, 3.2, ivory);
    box(0.28, 0.3, 0.28, 0, 9.32, 3.2, "glass");
    tube(0.045, 2.4, 0, 2.78, -10.2, brass);
    box(0.045, 1, 1.6, 0, 3.44, -11.02, "#146195");
    box(0.052, 0.18, 1.61, 0, 3.44, -11.02, "#ffcd31");
    box(0.052, 1.01, 0.18, 0, 3.44, -10.79, "#ffcd31");

    for (const [geometries, material] of [[parts, this.paint], [windows, this.glass]] as const) {
      const mesh = new THREE.Mesh(mergeGeometries(geometries), material);
      mesh.receiveShadow = true;
      prepare(material);
      this.root.add(mesh);
    }
    this.update(0);
  }

  /** Same swells as the water shader, sampled across the keel. */
  private swell(x: number, z: number) {
    let y = 0;
    for (let i = 0; i < Math.min(this.waveCount, waves.length); i++) {
      const [degrees, length, amplitude] = waves[i]!;
      const angle = degrees * Math.PI / 180, k = Math.PI * 2 / length;
      y += amplitude * Math.sin(k * (x * Math.sin(angle) - z * Math.cos(angle) - Math.sqrt(9.8 / k) * world.uTime.value));
    }
    return y * (0.6 + world.uWind.value);
  }

  update(dt: number) {
    // A normal room shares a crossing. The quay preview always opens on the approach.
    this.seconds = this.preview ? this.seconds + dt / 1000 : (clock.t / 1000) % (2 * Math.PI / 0.023);
    const { x, y: z, z: dx, w: dz } = ferryPose(this.seconds, this.pose);
    const front = this.swell(x + dx * 7, z + dz * 7), rear = this.swell(x - dx * 7, z - dz * 7);
    this.root.position.set(x, (front + rear) / 2, z);
    this.root.rotation.set((rear - front) / 14, Math.atan2(dx, dz), 0.018 * Math.sin(this.seconds * 1.2), "YXZ");
    this.glass.emissiveIntensity = 0.025 + 0.87 * world.uLamp.value;
  }

  dispose() {
    this.root.removeFromParent();
    for (const mesh of this.root.children) (mesh as THREE.Mesh).geometry.dispose();
    this.paint.dispose();
    this.glass.dispose();
  }
}
