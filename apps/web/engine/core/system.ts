/**
 * A part of the engine that does something every frame.
 *
 * `update` is the only per-frame entry point, and
 * must not allocate (rule 2): keep scratch objects on the instance.
 * `dtMs` is real milliseconds since the last frame; the sim clock has already
 * been advanced when it runs, so anything that moves reads `clock.t`.
 */
export interface System {
  update(dtMs: number): void;
  dispose(): void;
}
