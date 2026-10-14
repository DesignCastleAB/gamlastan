import type { CityData } from "./osm-city";

type XZ = [number, number];

/** the grid's cell, metres */
const CELL = 16;

/**
 * Is (x, z) on grass or earth — a park, a lawn, a tree's bed — rather than on
 * setts or asphalt? The same `greens` and `beds` the city lays its lawns and
 * beds from (city/osm-city.ts `ground`), so what the car's tyres mark
 * (actors/car-fx.ts) is only what could take a mark: rubber on stone, not on turf.
 *
 * Each green and bed is filed under every 16 m cell its bounds touch, so a
 * query looks at the handful in its own cell: cheap enough for every sliding
 * wheel every frame.
 */
export function softGround(data: CityData): (x: number, z: number) => boolean {
  type Soft = { ring: XZ[] } | { at: XZ; r: number };
  const cells = new Map<number, Soft[]>();
  const key = (i: number, j: number) => i * 100_003 + j;
  const file = (s: Soft, x0: number, z0: number, x1: number, z1: number) => {
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const k = key(i, j);
        const list = cells.get(k);
        if (list) list.push(s);
        else cells.set(k, [s]);
      }
  };
  for (const g of data.greens ?? []) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const [x, z] of g.outline) {
      x0 = Math.min(x0, x);
      z0 = Math.min(z0, z);
      x1 = Math.max(x1, x);
      z1 = Math.max(z1, z);
    }
    file({ ring: g.outline }, x0, z0, x1, z1);
  }
  // a lawn's edge is drawn ragged, up to 15% past its radius
  for (const b of data.beds ?? []) {
    const r = b.r * (b.lawn ? 1.15 : 1);
    file({ at: b.at, r }, b.at[0] - r, b.at[1] - r, b.at[0] + r, b.at[1] + r);
  }
  return (x, z) => {
    const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return false;
    for (const s of list) {
      if ("ring" in s ? inside(x, z, s.ring) : Math.hypot(x - s.at[0], z - s.at[1]) < s.r) return true;
    }
    return false;
  };
}

/** even–odd */
function inside(x: number, z: number, ring: XZ[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}
