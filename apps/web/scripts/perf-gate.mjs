/**
 * `pnpm perf` — the frame must not get slower.
 *
 * Runs the perf probe on the city — `q=high`, 1080p, Stockholm 13:12 on
 * 2026-09-27 so the light is always the same — at `home` (the whole city from
 * the south-west), `close` (over the roofs) and `street` (at eye height in a
 * lane), and compares each view's p95 frame time with the reference run
 * recorded in apps/web/perf-log.json. More than 10% *and* more than half a
 * millisecond slower anywhere fails, with the numbers. The probe runs twice
 * and each view keeps its better run: at a 5 ms frame, 10% is under a
 * millisecond, which one run on a busy machine wobbles by on its own.
 *
 * `--ref=<label>` picks another reference; `--record` appends this run — each
 * view's best of `--runs=` (default 2) — to the log under `--label=`, so it can
 * become the next reference. Record a reference on a quiet machine: another
 * tab rendering the city shares the GPU, and its frames land in these.
 *
 * Needs a dev server: `--port=3205` (default 3200) or `--url=`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const web = resolve(import.meta.dirname, "..");
const logPath = resolve(web, "perf-log.json");

const SUITES = {
  gamla: { extra: "walk=0&q=high&date=2026-09-27&t=0.55", views: ["home", "close", "street"], ref: "gamla-default-high-1080p" },
};
const suiteName = arg("suite", "gamla");
const suite = SUITES[suiteName];
if (!suite) {
  console.error(`no suite "${suiteName}" (${Object.keys(SUITES).join(", ")})`);
  process.exit(2);
}
const refLabel = arg("ref", suite.ref);
const url = arg("url", `http://localhost:${arg("port", "3200")}/`);
const TOLERANCE = 1.1;
const FLOOR_MS = 0.5;
const RUNS = Math.max(1, Number(arg("runs", "2")));

const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) : [];
const ref = [...log].reverse().find((r) => r.label === refLabel);
const recording = process.argv.includes("--record");
if (!ref && !recording) {
  console.error(`no reference run labelled "${refLabel}" in apps/web/perf-log.json`);
  process.exit(2);
}

const SIZE = "1920x1080";
const probe = ["scripts/perf-probe.mjs", `--url=${url}`, `--views=${suite.views.join(",")}`, `--extra=${suite.extra}`, `--size=${SIZE}`];
const now = {};
const line = new RegExp(`^(${suite.views.join("|")})\\s`);
for (let run = 0; run < RUNS; run++) {
  const out = execFileSync("node", probe, { cwd: web, encoding: "utf8" });
  for (const l of out.split("\n").filter((l) => line.test(l))) {
    const view = l.split(/\s+/)[0];
    const r = JSON.parse(l.slice(l.indexOf("{")));
    if (!now[view] || r.p95 < now[view].p95) now[view] = r;
  }
}
// what is recorded is what is compared: each view's best run
if (recording) {
  log.push({ label: arg("label", "perf-gate"), at: new Date().toISOString(), size: SIZE, extra: suite.extra, suite: suiteName, runs: RUNS, views: now });
  writeFileSync(logPath, JSON.stringify(log, null, 2) + "\n");
}
if (!ref) {
  console.log(`recorded; no reference "${refLabel}" to compare with yet`);
  for (const view of suite.views) console.log(`  ${view.padEnd(12)} p95 ${now[view]?.p95} ms  draws ${now[view]?.callsPerFrame}`);
  process.exit(0);
}

let bad = 0;
console.log(`${suiteName}: against "${refLabel}" (${ref.at.slice(0, 10)}), p95 frame time (best of ${RUNS}); fails above +${Math.round((TOLERANCE - 1) * 100)}% and +${FLOOR_MS} ms`);
for (const view of suite.views) {
  const was = ref.views[view]?.p95;
  const is = now[view]?.p95;
  if (was === undefined || is === undefined) {
    console.log(`  ${view.padEnd(12)} no numbers`);
    bad++;
    continue;
  }
  const worse = is > was * TOLERANCE && is - was > FLOOR_MS;
  if (worse) bad++;
  console.log(`  ${worse ? "FAIL" : "ok  "}  ${view.padEnd(12)} ${was.toFixed(2)} ms → ${is.toFixed(2)} ms  (${(((is - was) / was) * 100).toFixed(0)}%)  draws ${ref.views[view].callsPerFrame} → ${now[view].callsPerFrame}`);
}
process.exit(bad ? 1 : 0);
