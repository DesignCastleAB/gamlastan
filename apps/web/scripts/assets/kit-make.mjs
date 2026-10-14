/**
 * `pnpm kit:make` — regenerate the Blender kit and heroes, then build them for the engine.
 *
 *   pnpm kit:make                 every generator
 *   pnpm kit:make kit-window      only the named pieces
 *
 * Needs `blender` on PATH (brew install --cask blender) and, for KTX2 textures,
 * `basisu` (brew install basis_universal).
 */
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const web = resolve(import.meta.dirname, "../..");
const repo = resolve(web, "../..");
const only = process.argv.slice(2);
const generators = ["blender/kit/parts.py", "blender/kit/heroes.py"].filter((g) => existsSync(resolve(repo, g)));

// a full run starts clean, so a piece that was removed from a generator does not linger
if (!only.length) rmSync(resolve(web, "assets-src/generated"), { recursive: true, force: true });

for (const g of generators) {
  execFileSync("blender", ["--background", "--factory-startup", "--python", resolve(repo, g), "--", ...only], {
    stdio: ["ignore", "inherit", "inherit"],
    cwd: repo,
  });
}
execFileSync("pnpm", ["-s", "assets:engine", ...only], { stdio: "inherit", cwd: web });
execFileSync("pnpm", ["-s", "assets:engine-audit"], { stdio: "inherit", cwd: web });
