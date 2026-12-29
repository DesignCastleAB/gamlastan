/** Footpaths inside the open part of Stortorget, clear of the benches and trees.
 * Pairs share their progress but walk on opposite sides of the path. */
type Stop = readonly [x: number, z: number, pause: number];
const paths: Stop[][] = [
  [[13, 1, 8], [14, -6, 0], [1, -3, 5], [6, 7, 0], [12, 8, 4]],
  [[-12, 6, 6], [-13, 0, 0], [-9, 2, 0], [-6, 10, 4], [-9, 15, 0]],
  [[7, 11, 0], [14, 5, 6], [18, 3, 0], [17, -4, 3], [8, -2, 0]],
  [[-1, 12, 3], [3, 8, 0], [12, 9, 4], [4, 13, 0]],
  [[17, -9, 0], [8, -5, 5], [17, -3, 0], [22, -7, 3]],
];

export class Promenade {
  readonly members: number;
  private readonly path: Stop[];
  private target = 1;
  private remaining: number;
  x: number;
  z: number;
  heading: number;
  distance = 0;
  talking = 0;
  walking = false;

  constructor(readonly route: number) {
    this.path = paths[route]!;
    this.members = route < 3 ? 2 : 1;
    [this.x, this.z, this.remaining] = this.path[0]!;
    this.heading = Math.atan2(this.path[1]![0] - this.x, this.path[1]![1] - this.z);
    this.talking = this.remaining && this.members === 2 ? 1 : 0;
  }

  update(dt: number, wet: number, night: number) {
    this.remaining = Math.max(0, this.remaining - dt * (1 + wet + night * 0.6));
    this.walking = this.remaining === 0;
    this.talking += ((this.walking || this.members === 1 ? 0 : 1) - this.talking) * Math.min(1, dt * 4);
    if (!this.walking) return;
    const [x, z, pause] = this.path[this.target]!;
    const dx = x - this.x, dz = z - this.z;
    const d = Math.hypot(dx, dz);
    const step = Math.min(d, dt * (1.04 + this.route * 0.094 + wet * 0.31));
    const angle = Math.atan2(dx, dz) - this.heading;
    this.heading += Math.atan2(Math.sin(angle), Math.cos(angle)) * Math.min(1, dt * 4);
    this.distance += step;
    this.x += step * dx / (d || 1);
    this.z += step * dz / (d || 1);
    if (step === d) {
      this.remaining = pause;
      this.target = (this.target + 1) % this.path.length;
    }
  }

  /** Companions turn to face one another when they pause. */
  pose(member: number, out: { x: number; z: number; heading: number }) {
    const side = this.members === 1 ? 0 : member === 0 ? -1 : 1;
    const spacing = 0.54 + this.talking * 0.13;
    out.x = this.x + Math.cos(this.heading) * spacing * side;
    out.z = this.z - Math.sin(this.heading) * spacing * side;
    out.heading = this.heading - this.talking * side * Math.PI / 2;
  }
}
