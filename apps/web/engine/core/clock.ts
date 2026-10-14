/**
 * The world's clock: the instant the sun, the sky and the weather are drawn
 * for, as epoch milliseconds.
 *
 * It runs at wall-clock speed by default, so the city shows the time of day
 * it is in Stockholm right now. `?speed=` runs it faster (a day in a minute
 * at 1440), `?t=` sets a time of day, and the engine can move it by hand
 * (`setTimeOfDay`). `advance` is called once a frame with the frame's length.
 */
export const clock = {
  /** epoch ms */
  t: Date.now(),
  /** how many clock seconds pass per real second */
  speed: 1,
};

export function advance(dtMs: number) {
  clock.t += dtMs * clock.speed;
}

/** Set how fast the clock runs; 1 is real time. Anything that is not a positive number is 1. */
export function setSpeed(speed: number) {
  clock.speed = Number.isFinite(speed) && speed > 0 ? speed : 1;
}
