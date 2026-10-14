/**
 * The frame counters the probe scripts read. The engine's status (four times
 * a second) keeps them current (components/EngineWorld.tsx).
 */
export const perf = { frameMs: 0, frames: 0, ready: false, readyAt: 30, idle: false, cap: 0 };
