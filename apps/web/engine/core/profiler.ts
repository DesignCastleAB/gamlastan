import type * as THREE from "three";

/**
 * Frame counters, and the `?stats` overlay that shows them.
 *
 * `renderer.info` resets on every `render()` call, so on its own it reports
 * only the last pass of a frame. The engine turns the auto-reset off and calls
 * `beginFrame` / `endFrame` around the whole frame, so what is shown is what the
 * frame really cost: every pass, every shadow map.
 */
export class Profiler {
  frameMs = 16.7;
  calls = 0;
  triangles = 0;

  private el: HTMLDivElement | null = null;
  private lastPaint = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer, overlay: boolean) {
    renderer.info.autoReset = false;
    if (overlay) {
      this.el = document.createElement("div");
      this.el.style.cssText =
        "position:fixed;left:8px;top:8px;z-index:50;padding:6px 8px;font:11px/1.35 ui-monospace,monospace;" +
        "color:#e8e4da;background:rgba(20,22,26,.72);border-radius:4px;pointer-events:none;white-space:pre";
      document.body.appendChild(this.el);
    }
  }

  beginFrame() {
    this.renderer.info.reset();
  }

  endFrame(dtMs: number, now: number) {
    if (dtMs > 0) this.frameMs = this.frameMs * 0.92 + dtMs * 0.08;
    this.calls = this.renderer.info.render.calls;
    this.triangles = this.renderer.info.render.triangles;
    if (this.el && now - this.lastPaint > 250) {
      this.lastPaint = now;
      const m = this.renderer.info.memory;
      this.el.textContent =
        `${(1000 / this.frameMs).toFixed(0)} fps  ${this.frameMs.toFixed(1)} ms\n` +
        `${this.calls} draws  ${(this.triangles / 1e6).toFixed(2)} M tris\n` +
        `${m.geometries} geo  ${m.textures} tex  ${this.renderer.info.programs?.length ?? 0} prog`;
    }
  }

  dispose() {
    this.el?.remove();
  }
}
