/** A slow frame here and there is normal while streaming the city. Require
 * two slow windows to reduce resolution and four fast ones to restore it. */
export class DynamicResolution {
  private elapsed = 0;
  private frames = 0;
  private pressure = 0;
  private steps = 0;

  get scale() { return 1 - this.steps * 0.1; }

  sample(ms: number) {
    if (ms <= 0 || ms > 250) return false;
    this.elapsed += ms;
    this.frames++;
    if (this.elapsed < 1800) return false;
    const mean = this.elapsed / this.frames;
    this.elapsed = this.frames = 0;
    if (mean > 34) this.pressure = Math.max(0, this.pressure) + 1;
    else if (mean < 20) this.pressure = Math.min(0, this.pressure) - 1;
    else this.pressure = 0;
    const old = this.steps;
    if (this.pressure >= 2 || this.pressure <= -4) {
      this.steps = Math.max(0, Math.min(3, old + Math.sign(this.pressure)));
      this.pressure = 0;
    }
    return old !== this.steps;
  }
}
