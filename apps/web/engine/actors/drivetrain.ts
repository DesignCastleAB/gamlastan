import { ASPHALT, GRASS, PAVEMENT, SETTS } from "../city/surface-map";
import type { CarSpec } from "./garage";

/**
 * Engine, gearbox and what the tyres have to work with: the numbers behind
 * actors/car.ts, as plain functions of the car's data sheet (tested in
 * scripts/city/car.test.ts).
 */
const IDLE = 850;
/** driveline losses */
const EFFICIENCY = 0.86;
/** a change takes this long, the drive interrupted, s */
const SHIFT = 0.16;

/** The engine's pull at `rpm`, of its most: full from a third of the way up to three quarters, falling away to the redline. */
export function torqueAt(rpm: number, redline: number): number {
  const u = rpm / redline;
  if (u < 0.33) return 0.55 + 0.45 * Math.sin(((u / 0.33) * Math.PI) / 2);
  if (u < 0.75) return 1;
  if (u < 1) return 1 - 0.28 * ((u - 0.75) / 0.25) ** 1.5;
  return Math.max(0, 0.72 - (u - 1) * 14);
}

export class Drivetrain {
  /** 0-based */
  gear = 0;
  rpm = IDLE;
  private shifting = 0;
  private held = 0;

  constructor(
    private readonly spec: CarSpec,
    /** the driven wheels' radius, m */
    private readonly radius: number,
  ) {}

  private rpmIn(gear: number, speed: number) {
    return ((Math.abs(speed) / this.radius) * 60 * this.spec.gears[gear]! * this.spec.final) / (2 * Math.PI);
  }

  /**
   * One step: the force at the wheels, N, for this throttle (0..1) at this road
   * speed, and the gearbox's own mind about which gear that wants. Off the
   * throttle the engine holds the car back, more in a low gear.
   */
  step(h: number, speed: number, throttle: number): number {
    const { spec } = this;
    this.shifting = Math.max(0, this.shifting - h);
    this.held += h;
    const now = this.rpmIn(this.gear, speed);
    if (!this.shifting && this.held > 0.5) {
      // foot down it runs each gear out; driving gently it changes up early, as an automatic does
      const up = spec.redline * (0.46 + 0.48 * throttle);
      const down = spec.redline * (0.2 + 0.24 * throttle);
      if (now > up && this.gear < spec.gears.length - 1) this.shift(1);
      else if (now < down && this.gear > 0 && this.rpmIn(this.gear - 1, speed) < spec.redline * 0.88) this.shift(-1);
    }
    const ratio = spec.gears[this.gear]! * spec.final;
    // below idle the clutch (or converter) slips and lets the engine pull from where it is strong
    const turning = Math.max(this.rpmIn(this.gear, speed), IDLE + throttle * spec.redline * 0.24);
    this.rpm += (Math.min(turning, spec.redline * 1.02) - this.rpm) * (1 - Math.exp(-14 * h));
    if (throttle <= 0) return speed > 1.5 ? -(spec.torque * 0.09 * ratio * Math.min(this.rpm / spec.redline + 0.2, 1)) / this.radius : 0;
    const governor = Math.min(Math.max((1 - (speed * 3.6) / spec.topSpeed) / 0.05, 0), 1);
    const drive = (spec.torque * torqueAt(this.rpm, spec.redline) * throttle * ratio * EFFICIENCY) / this.radius;
    return drive * governor * (this.shifting ? 0.15 : 1);
  }

  private shift(d: 1 | -1) {
    this.gear += d;
    this.shifting = SHIFT;
    this.held = 0;
  }

  reset() {
    this.gear = 0;
    this.rpm = IDLE;
    this.shifting = this.held = 0;
  }
}

/**
 * The friction between an ordinary road tyre and what is under it, dry, wet or
 * under snow: published ranges for asphalt (0.9–1.05 dry, ~0.7 wet), setts
 * (lower, and much lower wet: polished granite), grass, and packed snow on
 * winter tyres (~0.35, more on the carriageway, which is ploughed and driven).
 */
export function gripOn(surface: number, wet: number, snow: number): number {
  const [dry, rain, white] =
    surface === ASPHALT ? [1.02, 0.74, 0.5]
    : surface === SETTS ? [0.86, 0.5, 0.36]
    : surface === PAVEMENT ? [0.94, 0.64, 0.38]
    : surface === GRASS ? [0.5, 0.32, 0.28]
    : [0.88, 0.55, 0.36];
  const g = dry! + (rain! - dry!) * wet;
  return g + (white! - g) * snow;
}

/** Rolling resistance, as a share of the weight: a lawn holds a car back, a road hardly. */
export function rollOn(surface: number, snow: number): number {
  const r = surface === GRASS ? 0.09 : surface === SETTS ? 0.018 : 0.012;
  return r + 0.02 * snow;
}
