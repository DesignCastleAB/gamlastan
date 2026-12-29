import type { CityData } from "./osm-city";
import { KERB, RoadIndex, along, type XZ } from "./road-plan";

/**
 * What is underfoot, and under the wheel: asphalt, setts, a pavement, stone
 * slabs or grass — one byte every half metre over the islands, painted from
 * the same outlines the city is drawn from. A tyre's grip (actors/car.ts), the
 * height of a pavement (city/terrain.ts `at`) and where a sign may stand all
 * ask it.
 */
export const WATER = 0;
export const STONE = 1;
export const SETTS = 2;
export const GRASS = 3;
export const ASPHALT = 4;
export const PAVEMENT = 5;

const CELL = 0.5;

export class SurfaceMap {
  private readonly x0: number;
  private readonly z0: number;
  private readonly w: number;
  private readonly h: number;
  private readonly px: Uint8Array;
  /** where the kerb is dropped: across the road at each painted crossing */
  private readonly drops: { x: number; z: number; ux: number; uz: number; reach: number }[] = [];

  constructor(data: CityData) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const i of data.islands)
      for (const [x, z] of i.outline) {
        x0 = Math.min(x0, x);
        z0 = Math.min(z0, z);
        x1 = Math.max(x1, x);
        z1 = Math.max(z1, z);
      }
    if (!(x1 > x0)) x0 = z0 = x1 = z1 = 0;
    this.x0 = x0 - 2;
    this.z0 = z0 - 2;
    this.w = Math.ceil((x1 - x0 + 4) / CELL);
    this.h = Math.ceil((z1 - z0 + 4) / CELL);
    this.px = new Uint8Array(this.w * this.h);
    for (const i of data.islands) this.fill([i.outline], STONE);
    for (const s of data.squares) this.fill([s.outline], SETTS);
    for (const st of data.streets)
      if (!st.bridge)
        for (let i = 1; i < st.points.length; i++) {
          const [ax, az] = st.points[i - 1]!;
          const [bx, bz] = st.points[i]!;
          const l = Math.hypot(bx - ax, bz - az);
          if (l < 0.01) continue;
          const px = (-(bz - az) / l) * (st.width / 2);
          const pz = ((bx - ax) / l) * (st.width / 2);
          this.fill([[[ax + px, az + pz], [bx + px, bz + pz], [bx - px, bz - pz], [ax - px, az - pz]]], st.road ? ASPHALT : SETTS);
        }
    for (const g of data.greens ?? []) this.fill([g.outline], GRASS);
    for (const b of data.beds ?? []) this.fill([Array.from({ length: 10 }, (_, k) => [b.at[0] + Math.cos((k / 5) * Math.PI) * b.r, b.at[1] + Math.sin((k / 5) * Math.PI) * b.r] as XZ)], GRASS);
    const roads = data.roads;
    if (!roads) return;
    for (const p of roads.walk) this.fill(p, PAVEMENT);
    for (const p of roads.road) this.fill(p, ASPHALT);
    const index = new RoadIndex(data);
    for (const n of roads.nodes) {
      if (n.k !== "crossing" || !n.zebra) continue;
      const l = index.byId.get(n.way ?? -1);
      if (!l) continue;
      const p = along(l, n.s ?? 0);
      this.drops.push({ x: n.at[0], z: n.at[1], ux: p.ux, uz: p.uz, reach: l.half + 5 });
    }
  }

  /** even–odd scanlines through the cells' middles; holes cut themselves out */
  private fill(rings: XZ[][], v: number) {
    let lo = Infinity, hi = -Infinity;
    for (const r of rings)
      for (const [, z] of r) {
        lo = Math.min(lo, z);
        hi = Math.max(hi, z);
      }
    const j0 = Math.max(0, Math.floor((lo - this.z0) / CELL));
    const j1 = Math.min(this.h - 1, Math.ceil((hi - this.z0) / CELL));
    const xs: number[] = [];
    for (let j = j0; j <= j1; j++) {
      const z = this.z0 + (j + 0.5) * CELL;
      xs.length = 0;
      for (const r of rings)
        for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
          const [xa, za] = r[i]!;
          const [xb, zb] = r[k]!;
          if (za > z !== zb > z) xs.push(xa + ((z - za) * (xb - xa)) / (zb - za));
        }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k]! - this.x0) / CELL - 0.5));
        const i1 = Math.min(this.w - 1, Math.floor((xs[k + 1]! - this.x0) / CELL - 0.5));
        if (i1 >= i0) this.px.fill(v, j * this.w + i0, j * this.w + i1 + 1);
      }
    }
  }

  at(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / CELL);
    const j = Math.floor((z - this.z0) / CELL);
    return i < 0 || j < 0 || i >= this.w || j >= this.h ? WATER : this.px[j * this.w + i]!;
  }

  /** how far a pavement stands over the road here: a kerb, dropped to almost nothing where a crossing meets it */
  rise(x: number, z: number): number {
    let k = 1;
    for (const d of this.drops) {
      const dx = x - d.x;
      const dz = z - d.z;
      if (Math.abs(dx) > d.reach || Math.abs(dz) > d.reach) continue;
      if (Math.abs(-d.uz * dx + d.ux * dz) > d.reach) continue;
      const a = Math.min(Math.max((Math.abs(d.ux * dx + d.uz * dz) - 1.6) / 1.4, 0), 1);
      k = Math.min(k, a * a * (3 - 2 * a));
    }
    return 0.02 + (KERB - 0.02) * k;
  }

  /** the crossings' places, for cutting the pavement finely enough to dip there */
  nearDrop(x: number, z: number): boolean {
    return this.drops.some((d) => Math.abs(d.x - x) < d.reach + 2 && Math.abs(d.z - z) < d.reach + 2);
  }
}
