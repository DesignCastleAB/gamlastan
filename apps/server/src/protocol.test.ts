import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS, decode, encode, sanitizeName } from "@gamlastan/protocol";

test("sanitizeName trims, collapses, strips control chars and enforces limits", () => {
  assert.equal(sanitizeName("  Anna   Lund \n"), "Anna Lund");
  assert.equal(sanitizeName("An\u0000na"), "Anna");
  assert.equal(sanitizeName("Åsa-Li_O'Hara 9"), "Åsa-Li_O'Hara 9");
  assert.equal(sanitizeName("名前"), "名前");
  assert.equal(sanitizeName("A"), null);
  assert.equal(sanitizeName(""), null);
  assert.equal(sanitizeName("x".repeat(LIMITS.nameMax + 1)), null);
  assert.equal(sanitizeName("Anna!"), null);
  assert.equal(sanitizeName("<b>Anna</b>"), null);
  assert.equal(sanitizeName("anna@example"), null);
});

test("decode accepts well-formed messages and rejects the rest", () => {
  assert.deepEqual(decode(encode({ t: "join", name: "Anna", look: "remy" })), { t: "join", name: "Anna", look: "remy" });
  assert.deepEqual(decode('{"t":"state","x":1,"y":0,"z":-2,"facing":0.5,"anim":"walk"}'), {
    t: "state",
    x: 1,
    y: 0,
    z: -2,
    facing: 0.5,
    anim: "walk",
  });
  // the emotes posed by hand on the client (wave, sit) travel as anims like the clips do
  for (const anim of ["idle", "walk", "run", "jump", "dance", "wave", "sit"]) {
    assert.equal((decode(`{"t":"state","x":0,"y":0,"z":0,"facing":0,"anim":"${anim}"}`) as { anim?: string } | null)?.anim, anim);
  }
  assert.deepEqual(decode('{"t":"chat","text":"hi"}'), { t: "chat", text: "hi" });
  assert.deepEqual(decode('{"t":"ping","at":5}'), { t: "ping", at: 5 });
  assert.deepEqual(decode('{"t":"left","id":"abc"}'), { t: "left", id: "abc" });
  assert.deepEqual(decode('{"t":"error","reason":"full"}'), { t: "error", reason: "full" });

  for (const bad of [
    "",
    "nope",
    "[]",
    "null",
    "42",
    '{"t":"nope"}',
    '{"t":"join","name":"Anna"}',
    '{"t":"join","name":"Anna","look":"dragon"}',
    '{"t":"join","name":5,"look":"remy"}',
    '{"t":"state","x":"1","y":0,"z":0,"facing":0,"anim":"walk"}',
    '{"t":"state","x":1,"y":0,"z":0,"facing":0,"anim":"fly"}',
    '{"t":"state","x":1,"y":0,"z":0,"facing":null,"anim":"idle"}',
    '{"t":"chat","text":7}',
    '{"t":"ping","at":"now"}',
    '{"t":"error","reason":"meh"}',
    '{"t":"snapshot","at":1,"players":[{"id":"a"}]}',
  ]) {
    assert.equal(decode(bad), null, bad);
  }
  // Unknown extra fields are dropped, not forwarded.
  const extra = decode('{"t":"ping","at":1,"evil":"x"}') as Record<string, unknown>;
  assert.equal("evil" in extra, false);
});

test("decode keeps a join token and welcome's name and account", () => {
  assert.deepEqual(decode('{"t":"join","name":"Anna","look":"remy","token":"abc"}'), { t: "join", name: "Anna", look: "remy", token: "abc" });
  assert.equal(decode('{"t":"join","name":"Anna","look":"remy","token":5}'), null);
  const welcome = '{"t":"welcome","id":"a","name":"Anna 2","account":true,"players":[],"serverTime":1,"spawn":{"x":0,"z":0}}';
  assert.deepEqual(decode(welcome), { t: "welcome", id: "a", name: "Anna 2", account: true, players: [], serverTime: 1, spawn: { x: 0, z: 0 } });
  assert.equal(decode('{"t":"welcome","id":"a","players":[],"serverTime":1,"spawn":{"x":0,"z":0}}'), null);
  // a player without the account flag is not a PlayerState
  const joined = (account: string) => `{"t":"joined","player":{"id":"a","name":"Anna","look":"remy","x":0,"y":0,"z":0,"facing":0,"anim":"idle"${account}}}`;
  assert.notEqual(decode(joined(',"account":false')), null);
  assert.equal(decode(joined("")), null);
});

test("vehicle IDs round-trip through presence without changing on-foot messages", () => {
  const state = { t: "state", x: 2, y: 3, z: 4, facing: 1, anim: "idle" } as const;
  assert.deepEqual(decode(encode(state)), state);
  const car = { ...state, vehicle: "porsche-911" };
  assert.deepEqual(decode(encode(car)), car);
  assert.equal(decode(encode({ ...state, vehicle: "unlisted" })), null);
  const snapshot = { t: "snapshot", at: 1, players: [{ id: "p", x: 0, y: 0, z: 0, f: 0, a: "idle", vehicle: "kombi" }] } as const;
  assert.deepEqual(decode(JSON.stringify(snapshot)), snapshot);
});
