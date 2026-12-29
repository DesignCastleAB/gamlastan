import type { CityData } from "../city/osm-city";

type XZ = [number, number];

/**
 * The city's own benches and the kerb of Skeppsbron's quay. Each point
 * locates the walker's capsule, with the hips settling back onto the seat.
 *
 * City metres: +x east, −z north, the origin Stortorget's middle; a facing is
 * the walker's (radians, 0 along +z).
 */
export interface SitSpot {
  kind: "bench" | "quay";
  x: number;
  z: number;
  facing: number;
}

/** a spot nearer than this is the one `2` sits on; further, you sit where you stand */
export const SIT_REACH = 1.5;
/** Clear of both bench colliders when getting up, or one step in from the quay. */
export const SEAT_INSET = 0.36;
/** the quay's spots, this far apart */
const QUAY_STEP = 1.15;
/** the island's east side: Skeppsbron, from Slottsbacken down to Räntmästartrappan */
const QUAY_X_MIN = 250;
const QUAY_Z = [-130, 130] as const;

export function sitSpots(data: CityData, benches: readonly Omit<SitSpot, "kind">[] = []): SitSpot[] {
  const out: SitSpot[] = benches.map(({ x, z, facing }) => ({
    kind: "bench", facing,
    x: x + Math.sin(facing) * SEAT_INSET,
    z: z + Math.cos(facing) * SEAT_INSET,
  }));
  const island = data.islands.find((i) => i.name === "Stadsholmen")?.outline;
  if (island) {
    const sign = Math.sign(area(island)) || 1;
    for (let i = 0; i < island.length; i++) {
      const [ax, az] = island[i]!;
      const [bx, bz] = island[(i + 1) % island.length]!;
      if (ax < QUAY_X_MIN || bx < QUAY_X_MIN) continue;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1) continue;
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      // the inward normal: to the left of the edge for a positively wound ring
      const nx = -dz * sign;
      const nz = dx * sign;
      for (let s = QUAY_STEP / 2; s < len; s += QUAY_STEP) {
        const ex = ax + dx * s;
        const ez = az + dz * s;
        if (ez < QUAY_Z[0] || ez > QUAY_Z[1]) continue;
        // in from the kerb, facing out over the water
        out.push({ kind: "quay", x: ex + nx * SEAT_INSET, z: ez + nz * SEAT_INSET, facing: Math.atan2(-nx, -nz) });
      }
    }
  }
  return out;
}

/** The nearest spot to (x, z), and how far it is. */
export function nearestSitSpot(spots: readonly SitSpot[], x: number, z: number, occupied?: (seat: SitSpot) => boolean): (SitSpot & { distance: number }) | null {
  let best: SitSpot | null = null;
  let d2 = Infinity;
  for (const s of spots) {
    const d = (s.x - x) ** 2 + (s.z - z) ** 2;
    if (d < d2 && !occupied?.(s)) {
      best = s;
      d2 = d;
    }
  }
  return best && { ...best, distance: Math.sqrt(d2) };
}

/** the ring's signed area (shoelace over x, z): its sign says which way it winds */
function area(ring: readonly XZ[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [px, pz] = ring[i]!;
    const [qx, qz] = ring[(i + 1) % ring.length]!;
    a += px * qz - qx * pz;
  }
  return a / 2;
}
