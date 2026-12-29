import type { Poly, XZ } from "./road-plan";
import type { Terrain } from "./terrain";

/**
 * The raised pavements as solids: each laid on the ground, its top a kerb's
 * height over it (dropped at the crossings), its rim the kerb. The eye's
 * (city/roads.ts) and the body's (physics/city-physics.ts) are made from this
 * one cut, so the kerb a wheel climbs is the kerb that is drawn.
 */
export interface Slab {
  verts: XZ[];
  tris: number[];
  /** the outline and the holes, cut on the same points */
  rings: XZ[][];
}

/** cut long edges short where a crossing drops the kerb, so the dip has points to bend at */
function fine(T: Terrain, ring: XZ[]): XZ[] {
  const out: XZ[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    out.push(a);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.floor(len / 0.8);
    for (let k = 1; k < n; k++) {
      const p: XZ = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      if (T.surfaces.nearDrop(p[0], p[1])) out.push(p);
    }
  }
  return out;
}

export function slab(T: Terrain, poly: Poly): Slab {
  const [outer, ...holes] = poly.map((r) => fine(T, r));
  const d = T.drape(outer!, holes);
  return { verts: d.verts, tris: d.tris, rings: [d.ring, ...d.holes] };
}

/** where a bridge needs a railing: the edges of its deck with only water beyond */
export function railings(T: Terrain): { a: XZ; b: XZ; ya: number; yb: number }[] {
  const out: { a: XZ; b: XZ; ya: number; yb: number }[] = [];
  for (const st of T.data.streets) {
    if (!st.bridge || st.points.length < 2) continue;
    for (const seg of T.deckPieces(st))
      for (const [a, b, ya, yb, land] of seg) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (land || len < 0.2) continue;
        const nx = -(b[1] - a[1]) / len;
        const nz = (b[0] - a[0]) / len;
        for (const side of [1, -1]) {
          const off = (st.width / 2 - 0.12) * side;
          const at = (p: XZ, o: number): XZ => [p[0] + nx * o, p[1] + nz * o];
          // open wherever one can walk or drive on: another deck, or the shore
          const open = [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XZ, b].some((p) =>
            [0.5, 1.2].some((r) => {
              const [x, z] = at(p, off + r * side);
              return T.deck(x, z) !== null || T.surfaces.at(x, z) !== 0;
            }),
          );
          if (!open) out.push({ a: at(a, off), b: at(b, off), ya, yb });
        }
      }
  }
  return out;
}
