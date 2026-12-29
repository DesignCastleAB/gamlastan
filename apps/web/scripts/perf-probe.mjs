/**
 * The perf probe.
 *
 * Loads the city in headless Chrome with vsync and the frame-rate limit off,
 * so requestAnimationFrame runs as fast as the frame can be made and the
 * interval between frames is the frame's real cost. For each view it records
 * frame time p50/p95, fps, and what the renderer drew in one frame — summed
 * over every render() call in that frame, which is what counts: the post
 * chain's passes are renders too, and three's own `info` resets on each of them.
 *
 *   node scripts/perf-probe.mjs [--views=home,close,figures] [--seconds=6]
 *        [--size=1920x1080] [--url=http://localhost:3200/] [--port=3200] [--extra=q=high]
 *        [--label=baseline] [--out=perf-log.json]
 *
 * A view is a named camera pose (`home`, `close`, `figures`, `harbour`), or one
 * of the SCENES below: a pose of its own (`street`, up a lane of Gamla Stan).
 * Views that share a page are measured on one load. The page is opened over
 * the map (`walk=0`), so the camera can be posed; it reads `window.__engine`
 * for the renderer, views and readiness.
 */
import { chromium } from "playwright";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const arg = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const views = arg("views", "home,close,figures").split(",");
const seconds = Number(arg("seconds", "6"));
const [width, height] = arg("size", "1920x1080").split("x").map(Number);
const base = arg("url", `http://localhost:${arg("port", "3200")}/`);
const extra = arg("extra", "");
const label = arg("label", "run");
const out = arg("out", null);

/**
 * Views that are more than a named pose. `query` is laid over `--extra` (so a
 * scene's `t` replaces the run's); `pose` is [camera, target].
 */
const SCENES = {
  square: { pose: [[-2, 16.8, 5], [12, 16.2, 1]] },
  quay: { pose: [[338, 3.8, -2], [377, 3, 0]] },
  // at eye height up a lane of the old town towards a square: façades close by, lindens at the end
  street: { pose: [[-111, 3.9, -118], [-108, 4.6, -150]] },
  // the same after dark: the lanterns' light map and the lit windows
  "street-night": { pose: [[-111, 3.9, -118], [-108, 4.6, -150]], query: { t: "0.85" } },
};

const browser = await chromium.launch({
  headless: true,
  args: [
    "--ignore-gpu-blocklist",
    "--use-angle=metal",
    "--use-gl=angle",
    "--disable-gpu-vsync",
    "--disable-frame-rate-limit",
    "--enable-precise-memory-info",
  ],
});
const errors = [];

/** the page a view is measured on: the run's query with the scene's laid over it */
function pageQuery(view) {
  const q = new URLSearchParams(`snap=1&walk=0&view=home${extra ? "&" + extra : ""}`);
  for (const [k, v] of Object.entries(SCENES[view]?.query ?? {})) q.set(k, v);
  return q.toString();
}

/** Accumulate renderer.info over a whole frame, not over its last render() call. */
function installProbe() {
  const gl = window.__engine.renderer;
  gl.info.autoReset = false;
  const acc = { frames: 0, calls: 0, triangles: 0, maxCalls: 0, intervals: [] };
  let last = 0;
  const tick = (now) => {
    if (last) {
      acc.intervals.push(now - last);
      acc.frames++;
      acc.calls += gl.info.render.calls;
      acc.triangles += gl.info.render.triangles;
      acc.maxCalls = Math.max(acc.maxCalls, gl.info.render.calls);
    }
    last = now;
    gl.info.reset();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__probe = {
    reset() {
      acc.frames = acc.calls = acc.triangles = acc.maxCalls = 0;
      acc.intervals = [];
    },
    read() {
      const s = [...acc.intervals].sort((a, b) => a - b);
      const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
      const mean = s.reduce((a, b) => a + b, 0) / (s.length || 1);
      return {
        frames: acc.frames,
        fps: +(1000 / mean).toFixed(1),
        p50: +q(0.5).toFixed(2),
        p95: +q(0.95).toFixed(2),
        p99: +q(0.99).toFixed(2),
        callsPerFrame: Math.round(acc.calls / (acc.frames || 1)),
        maxCalls: acc.maxCalls,
        trianglesPerFrame: Math.round(acc.triangles / (acc.frames || 1)),
        geometries: gl.info.memory.geometries,
        textures: gl.info.memory.textures,
        programs: gl.info.programs?.length ?? null,
        heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(0) : null,
      };
    },
  };
}

// views grouped by the page they need, in the order asked
const pages = new Map();
for (const view of views) {
  const q = pageQuery(view);
  if (!pages.has(q)) pages.set(q, []);
  pages.get(q).push(view);
}

const results = {};
let readyMs = null;
for (const [query, group] of pages) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.addInitScript(() => {
    localStorage.setItem("gamlastan.name", "Probe");
    localStorage.setItem("gamlastan.help-seen", "1");
  });
  const t0 = Date.now();
  await page.goto(`${base}?${query}`, { waitUntil: "domcontentloaded" });
  // The game mounts only after the player has entered through the landing page.
  if (await page.locator("#landing-name").count()) {
    await page.locator(".landing-go").click();
  }
  await page.waitForFunction(() => window.__engine?.ready === true, null, { timeout: 180000 });
  readyMs ??= Date.now() - t0;
  await page.evaluate(installProbe);

  for (const view of group) {
    const scene = SCENES[view];
    if (scene?.pose) await page.evaluate(([p, t]) => window.__engine.setPose(p, t), scene.pose);
    else await page.evaluate((v) => window.__engine.setView(v), view);
    await page.waitForFunction(() => window.__engine?.ready === true, null, { timeout: 120000 });
    await page.waitForTimeout(1500); // let the camera land and caches settle
    await page.evaluate(() => window.__probe.reset());
    await page.waitForTimeout(seconds * 1000);
    results[view] = await page.evaluate(() => window.__probe.read());
    console.log(view.padEnd(12), JSON.stringify(results[view]));
  }
  await page.close();
}
await browser.close();

const record = {
  label,
  at: new Date().toISOString(),
  size: `${width}x${height}`,
  extra,
  readyMs,
  views: results,
  errors: errors.slice(0, 5),
};
console.log(`ready in ${readyMs} ms${errors.length ? `, ${errors.length} page errors` : ""}`);
if (out) {
  const log = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [];
  log.push(record);
  writeFileSync(out, JSON.stringify(log, null, 2) + "\n");
}
