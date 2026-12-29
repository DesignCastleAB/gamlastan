import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const web = resolve(__dirname, "..");
const cars = resolve(web, "world/cars.json");
const model = resolve(web, "public/engine/cars/porsche-911.glb");
const add = (...args: string[]) => spawnSync("pnpm", ["exec", "tsx", "scripts/car-add.ts", ...args], { cwd: web, encoding: "utf8" });

// only refusals and --inspect: the garage itself must not change under a test
test("car:add refuses what it cannot stand behind, and leaves the garage alone", () => {
  const before = readFileSync(cars, "utf8");
  const junk = join(tmpdir(), `not-a-car-${process.pid}.glb`);
  writeFileSync(junk, "this is not a model, whatever its name says");
  const cases: [string[], RegExp][] = [
    [["--file", model, "--name", "X"], /licence/],
    [["--file", model, "--name", "X", "--credit", "c", "--licence", "l", "--front", "nope", "--rear", "wheels.rear"], /no node "nope"/],
    [["--file", model, "--name", "X", "--credit", "c", "--licence", "l", "--scale", "10"], /its size in metres/],
    [["--file", junk], /not a binary glTF/],
    [["--remove", "porsche-911"], /start with/],
  ];
  for (const [args, why] of cases) {
    const r = add(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, why);
  }
  assert.equal(readFileSync(cars, "utf8"), before);
});

test("car:add --inspect finds the wheels", () => {
  const r = add("--file", model, "--inspect");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /wheels\.front/);
});
