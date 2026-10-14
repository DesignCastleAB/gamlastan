/**
 * Where the sun is over Stockholm at a given instant.
 *
 * The city is Gamla Stan, and its light is the light of 59° N: a low sun,
 * long golden and blue hours, bright June nights and dark December
 * afternoons. So the sun is not an invented arc but the real one, from the NOAA general solar position equations (accurate to well
 * under a degree, which is all a sky needs).
 *
 * World axes: +x east, +y up, -z north.
 */
export const STOCKHOLM = { lat: 59.3251, lon: 18.0711 };

const DEG = Math.PI / 180;

export interface SunPosition {
  /** radians above the horizon; negative below it */
  elevation: number;
  /** radians clockwise from north */
  azimuth: number;
}

/** The start of the year `epochMs` falls in, cached: the sun is asked every frame and the year rarely changes. */
let yearFrom = 0;
let yearTo = -1;
function yearStart(epochMs: number): number {
  if (epochMs < yearFrom || epochMs >= yearTo) {
    const y = new Date(epochMs).getUTCFullYear();
    yearFrom = Date.UTC(y, 0, 1);
    yearTo = Date.UTC(y + 1, 0, 1);
  }
  return yearFrom;
}

export function sunPosition(epochMs: number, out: SunPosition = { elevation: 0, azimuth: 0 }): SunPosition {
  const sinceYear = epochMs - yearStart(epochMs);
  const dayOfYear = Math.floor(sinceYear / 86_400_000) + 1;
  const hourUtc = (sinceYear % 86_400_000) / 3_600_000;

  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (hourUtc - 12) / 24);
  const eqTime =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);

  const trueSolarMin = hourUtc * 60 + eqTime + 4 * STOCKHOLM.lon;
  const hourAngle = (trueSolarMin / 4 - 180) * DEG;
  const lat = STOCKHOLM.lat * DEG;

  const cosZenith = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith)));
  out.elevation = Math.PI / 2 - zenith;
  // measured from south, westward; +π turns it into a compass bearing from north
  out.azimuth =
    Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
  return out;
}

/** Unit vector toward the sun in world axes. */
export function sunDirection(p: SunPosition, out: { x: number; y: number; z: number }) {
  const c = Math.cos(p.elevation);
  out.x = c * Math.sin(p.azimuth);
  out.y = Math.sin(p.elevation);
  out.z = -c * Math.cos(p.azimuth);
  return out;
}

/** Minutes east of UTC that Stockholm's wall clock stands at this instant (CET or CEST). */
export function stockholmOffsetMin(epochMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Stockholm",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(new Date(epochMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"));
  return Math.round((asUtc - Math.floor(epochMs / 60_000) * 60_000) / 60_000);
}

/** The instant at which Stockholm's wall clock reads `fraction` of the way through the day of `epochMs`. */
export function stockholmTimeOfDay(epochMs: number, fraction: number): number {
  const off = stockholmOffsetMin(epochMs) * 60_000;
  const localMidnight = Math.floor((epochMs + off) / 86_400_000) * 86_400_000 - off;
  return localMidnight + fraction * 86_400_000;
}
