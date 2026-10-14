// A sliding-window counter per key, in memory: enough for one process, and the
// server is one process. Keys that go quiet are forgotten on the next sweep.

export class RateLimit {
  private readonly hits = new Map<string, number[]>();
  private sweptAt = 0;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Would one more hit be within the limit? Counts nothing. */
  allows(key: string): boolean {
    return this.window(key).length < this.max;
  }

  /** Count one hit; false (and nothing counted) when this key is over its limit. */
  take(key: string): boolean {
    const times = this.window(key);
    if (times.length >= this.max) return false;
    times.push(this.now());
    return true;
  }

  /** The key's hits inside the window, older ones dropped. */
  private window(key: string): number[] {
    const at = this.now();
    this.sweep(at);
    let times = this.hits.get(key);
    if (!times) {
      times = [];
      this.hits.set(key, times);
    }
    while (times.length && at - times[0]! >= this.windowMs) times.shift();
    return times;
  }

  private sweep(at: number): void {
    if (at - this.sweptAt < this.windowMs) return;
    this.sweptAt = at;
    for (const [key, times] of this.hits) {
      if (!times.length || at - times[times.length - 1]! >= this.windowMs) this.hits.delete(key);
    }
  }
}
