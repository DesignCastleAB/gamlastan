import * as THREE from "three";

/**
 * The world's state, as shader uniforms every material shares
 * One object each, referenced — not copied — by
 * every program, so the sky sets night once and every window in the town
 * knows.
 *
 *   uTime  — seconds on the clock (wind, waves, smoke)
 *   uNight — 0 by day, 1 at night: the lit windows, the stars and the moon follow it
 *   uLamp  — 0 by day, 1 once the street lights are on: they come on at civil dusk, before the windows
 *   uWet   — 0 dry, 1 after rain: darker, glossier stone, puddles in the setts
 *   uSnow  — 0 none, 1 settled: white on everything that faces the sky
 *   uWind  — strength, 0..1, from the west
 */
export const world = {
  uTime: { value: 0 },
  uNight: { value: 0 },
  uLamp: { value: 0 },
  uWet: { value: 0 },
  uSnow: { value: 0 },
  uWind: { value: 0.4 },
};

/** Light colours: a lit window, a lane lamp. */
export const WINDOW_LIGHT = new THREE.Color("#ffc878");
export const LAMP_LIGHT = new THREE.Color("#ffe3c2");
