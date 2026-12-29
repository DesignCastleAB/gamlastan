import * as THREE from "three";
import type { Marks, Stroke } from "./road-marks";
import type { XZ } from "./road-plan";
import type { Terrain } from "./terrain";

/**
 * The roads' paint and the wheels' tracks, as two flat meshes on the asphalt
 * (city/road-marks.ts says where): one draw each for the whole town.
 *
 * `uv` is in metres: x across the stroke from its middle, over its half width
 * (-1..1), y along it. The paint is worn through in places by a noise in the
 * shader (city/materials.ts `paint`, `tracks`).
 */
/** the asphalt lies this much over the ground (city/osm-city.ts), and the paint on that */
export const ROAD_LIFT = 0.08;
const PAINT_LIFT = ROAD_LIFT + 0.012;
const TRACK_LIFT = ROAD_LIFT + 0.006;

class Flat {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uv: number[] = [];
  constructor(
    private readonly T: Terrain,
    private readonly lift: number,
  ) {}

  private vert([x, z]: XZ, u: number, v: number) {
    const T = this.T;
    const y = T.road(x, z);
    this.pos.push(x, y + this.lift, z);
    const nx = T.road(x - 0.6, z) - T.road(x + 0.6, z);
    const nz = T.road(x, z - 0.6) - T.road(x, z + 0.6);
    // over a deck's edge the slope would be a cliff: level there
    const l = Math.abs(nx) + Math.abs(nz) > 0.6 ? null : Math.hypot(nx, 1.2, nz);
    this.nor.push(l ? nx / l : 0, l ? 1.2 / l : 1, l ? nz / l : 0);
    this.uv.push(u, v);
  }

  private tri(a: [XZ, number, number], b: [XZ, number, number], c: [XZ, number, number]) {
    // up is anticlockwise seen from above: with z down the page, a negative turn in (x, z)
    const turn = (b[0][0] - a[0][0]) * (c[0][1] - a[0][1]) - (b[0][1] - a[0][1]) * (c[0][0] - a[0][0]);
    for (const p of turn < 0 ? [a, b, c] : [a, c, b]) this.vert(...p);
  }

  stroke(s: Stroke) {
    const p = s.pts;
    const side = p.map((q, i): XZ => {
      const a = p[Math.max(i - 1, 0)]!;
      const b = p[Math.min(i + 1, p.length - 1)]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(-(b[1] - a[1]) / l) * (s.width / 2), ((b[0] - a[0]) / l) * (s.width / 2)];
    });
    let v = 0;
    for (let i = 1; i < p.length; i++) {
      const len = Math.hypot(p[i]![0] - p[i - 1]![0], p[i]![1] - p[i - 1]![1]);
      // a long stroke across the slope is cut so that it lies on it
      const n = Math.max(1, Math.ceil(len / 1.5));
      for (let k = 0; k < n; k++) {
        const at = (t: number, sg: number): [XZ, number, number] => [
          [p[i - 1]![0] + (p[i]![0] - p[i - 1]![0]) * t + sg * (side[i - 1]![0] * (1 - t) + side[i]![0] * t), p[i - 1]![1] + (p[i]![1] - p[i - 1]![1]) * t + sg * (side[i - 1]![1] * (1 - t) + side[i]![1] * t)],
          sg,
          v + len * t,
        ];
        const a = at(k / n, -1), b = at((k + 1) / n, -1), c = at((k + 1) / n, 1), d = at(k / n, 1);
        this.tri(a, b, c);
        this.tri(a, c, d);
      }
      v += len;
    }
  }

  shape(ring: XZ[]) {
    for (let i = 1; i + 1 < ring.length; i++) this.tri([ring[0]!, 0, 0], [ring[i]!, 0, 0], [ring[i + 1]!, 0, 0]);
  }

  mesh(material: THREE.Material, name: string): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.name = name;
    m.receiveShadow = true;
    return m;
  }
}

export function roadPaint(T: Terrain, marks: Marks, paint: THREE.Material, tracks: THREE.Material): THREE.Mesh[] {
  const white = new Flat(T, PAINT_LIFT);
  for (const s of marks.strokes) white.stroke(s);
  for (const s of marks.shapes) white.shape(s);
  const worn = new Flat(T, TRACK_LIFT);
  for (const s of marks.tracks) worn.stroke(s);
  const w = worn.mesh(tracks, "gamla-stan:tracks");
  const p = white.mesh(paint, "gamla-stan:paint");
  // over the asphalt, the tracks first, and both before anything else that is see-through
  w.renderOrder = -4;
  p.renderOrder = -3;
  return [w, p];
}
