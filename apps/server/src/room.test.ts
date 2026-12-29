import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS, SPAWN, type ServerMsg } from "@gamlastan/protocol";
import { Room, type Conn } from "./room.js";

class FakeConn implements Conn {
  sent: ServerMsg[] = [];
  closed = false;
  send(msg: ServerMsg) {
    this.sent.push(msg);
  }
  close() {
    this.closed = true;
  }
  of<T extends ServerMsg["t"]>(t: T): Extract<ServerMsg, { t: T }>[] {
    return this.sent.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[];
  }
  last(): ServerMsg | undefined {
    return this.sent[this.sent.length - 1];
  }
}

/** A room with a controllable clock. */
function makeRoom() {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => (t += ms) };
  const room = new Room("test", { now: clock.now });
  return { room, clock };
}

function joinOk(room: Room, name: string, look = "remy") {
  const conn = new FakeConn();
  const res = room.join(conn, name, look);
  assert.equal(res.ok, true, `join ${name} should succeed`);
  if (!res.ok) throw new Error("unreachable");
  return { conn, player: res.player, id: res.player.id };
}

test("join sends welcome with spawn near Stortorget and broadcasts joined", () => {
  const { room } = makeRoom();
  const a = joinOk(room, "Anna");
  const welcome = a.conn.of("welcome")[0]!;
  assert.equal(welcome.id, a.id);
  assert.deepEqual(welcome.players, []);
  assert.ok(Math.abs(welcome.spawn.x - SPAWN.x) <= SPAWN.jitter);
  assert.ok(Math.abs(welcome.spawn.z - SPAWN.z) <= SPAWN.jitter);
  assert.equal(a.player.x, welcome.spawn.x);
  assert.equal(a.player.z, welcome.spawn.z);

  const b = joinOk(room, "Erik", "eve");
  const joined = a.conn.of("joined");
  assert.equal(joined.length, 1);
  assert.equal(joined[0]!.player.id, b.id);
  assert.equal(joined[0]!.player.name, "Erik");
  // The newcomer's welcome lists Anna but not Erik himself.
  const bw = b.conn.of("welcome")[0]!;
  assert.deepEqual(
    bw.players.map((p) => p.name),
    ["Anna"],
  );
  assert.equal(b.conn.of("joined").length, 0);
});

test("room cap rejects the 51st player with error full", () => {
  const { room } = makeRoom();
  for (let i = 0; i < LIMITS.roomCap; i++) joinOk(room, `Player ${i}`);
  assert.equal(room.size, LIMITS.roomCap);
  const conn = new FakeConn();
  const res = room.join(conn, "Late", "remy");
  assert.deepEqual(res, { ok: false, reason: "full" });
  assert.deepEqual(conn.last(), { t: "error", reason: "full" });
  assert.equal(room.size, LIMITS.roomCap);
});

test("names are made unique by appending a number", () => {
  const { room } = makeRoom();
  assert.equal(joinOk(room, "Anna").player.name, "Anna");
  assert.equal(joinOk(room, "Anna").player.name, "Anna 2");
  // Uniqueness is case-insensitive, but the player's own casing is kept.
  assert.equal(joinOk(room, "  anna ").player.name, "anna 3");
  assert.equal(joinOk(room, "Anna 2").player.name, "Anna 2 2");
});

test("unique suffix keeps names within nameMax", () => {
  const { room } = makeRoom();
  const long = "A".repeat(LIMITS.nameMax);
  assert.equal(joinOk(room, long).player.name, long);
  const second = joinOk(room, long).player.name;
  assert.ok(second.length <= LIMITS.nameMax);
  assert.ok(second.endsWith(" 2"));
});

test("bad names are rejected with error bad-name", () => {
  const { room } = makeRoom();
  for (const bad of ["", " ", "A", "x".repeat(LIMITS.nameMax + 1), "<script>", "\u0000\u0001", "😀😀"]) {
    const conn = new FakeConn();
    const res = room.join(conn, bad, "remy");
    assert.deepEqual(res, { ok: false, reason: "bad-name" }, JSON.stringify(bad));
    assert.deepEqual(conn.last(), { t: "error", reason: "bad-name" });
  }
  assert.equal(room.size, 0);
  // Unicode letters, digits, space, - _ ' are fine; whitespace is collapsed.
  assert.equal(joinOk(room, "Åsa  Öberg-O'Neil_2").player.name, "Åsa Öberg-O'Neil_2");
  // Control characters are stripped rather than rejected.
  assert.equal(joinOk(room, "An\u0000na\u001f").player.name, "Anna");
});

test("unknown looks are rejected with error bad-look", () => {
  const { room } = makeRoom();
  const conn = new FakeConn();
  const res = room.join(conn, "Anna", "dragon");
  assert.deepEqual(res, { ok: false, reason: "bad-look" });
  assert.deepEqual(conn.last(), { t: "error", reason: "bad-look" });
  assert.equal(room.size, 0);
});

test("chat is broadcast to everyone, sanitised and clamped", () => {
  const { room } = makeRoom();
  const a = joinOk(room, "Anna");
  const b = joinOk(room, "Erik");
  const long = "  hej\u0007 " + "x".repeat(LIMITS.chatMax + 50);
  assert.equal(room.onChat(a.id, long), true);
  const got = b.conn.of("chat");
  assert.equal(got.length, 1);
  assert.equal(got[0]!.id, a.id);
  assert.equal(got[0]!.name, "Anna");
  assert.equal(got[0]!.text.length, LIMITS.chatMax);
  assert.ok(got[0]!.text.startsWith("hej x"));
  assert.ok(!got[0]!.text.includes("\u0007"));
  // The sender hears their own line too.
  assert.equal(a.conn.of("chat").length, 1);
  // Empty chat is dropped silently.
  assert.equal(room.onChat(a.id, "   \u0000 "), false);
  assert.equal(b.conn.of("chat").length, 1);
});

test("chat rate limit: 1/s and 5/10s, error rate to the sender only", () => {
  const { room, clock } = makeRoom();
  const a = joinOk(room, "Anna");
  const b = joinOk(room, "Erik");

  assert.equal(room.onChat(a.id, "one"), true);
  assert.equal(room.onChat(a.id, "two"), false); // same second
  assert.deepEqual(a.conn.last(), { t: "error", reason: "rate" });
  assert.equal(b.conn.of("error").length, 0);
  assert.equal(b.conn.of("chat").length, 1);

  // One per second is fine up to five in ten seconds.
  for (let i = 0; i < LIMITS.chatPer10s - 1; i++) {
    clock.advance(1000);
    assert.equal(room.onChat(a.id, `line ${i}`), true);
  }
  clock.advance(1000);
  assert.equal(room.onChat(a.id, "sixth"), false);
  assert.deepEqual(a.conn.last(), { t: "error", reason: "rate" });
  assert.equal(b.conn.of("chat").length, LIMITS.chatPer10s);

  // After the window slides past, chat flows again.
  clock.advance(10_000);
  assert.equal(room.onChat(a.id, "later"), true);
});

test("state rate limit drops extra updates within a second", () => {
  const { room, clock } = makeRoom();
  const a = joinOk(room, "Anna");
  let accepted = 0;
  for (let i = 0; i < LIMITS.statePerSecond + 10; i++) {
    clock.advance(10);
    if (room.onState(a.id, { x: a.player.x, y: 0, z: a.player.z, facing: i, anim: "walk" })) accepted++;
  }
  assert.equal(accepted, LIMITS.statePerSecond);
  clock.advance(1000);
  assert.equal(room.onState(a.id, { x: a.player.x, y: 0, z: a.player.z, facing: 1, anim: "idle" }), true);
});

test("speed clamp keeps the last accepted position when a move is too fast", () => {
  const { room, clock } = makeRoom();
  const a = joinOk(room, "Anna");
  const { x: sx, z: sz } = a.player;

  // 1 s later, 5 m away: 5 m/s, fine.
  clock.advance(1000);
  assert.equal(room.onState(a.id, { x: sx + 5, y: 0, z: sz, facing: 0.5, anim: "run" }), true);
  assert.equal(room.get(a.id)!.x, sx + 5);

  // 1 s later, 100 m away: too fast. Position stays, facing/anim/y still apply.
  clock.advance(1000);
  assert.equal(room.onState(a.id, { x: sx + 105, y: 2, z: sz + 7, facing: 1.5, anim: "jump" }), false);
  const s = room.get(a.id)!;
  assert.equal(s.x, sx + 5);
  assert.equal(s.z, sz);
  assert.equal(s.y, 2);
  assert.equal(s.facing, 1.5);
  assert.equal(s.anim, "jump");

  // y is ignored for the speed check: a 50 m fall in a second is accepted.
  clock.advance(1000);
  assert.equal(room.onState(a.id, { x: sx + 5, y: -50, z: sz, facing: 0, anim: "idle" }), true);
  assert.equal(room.get(a.id)!.y, -50);

  // Snapshot reflects the clamped position.
  const snap = room.tick();
  const me = snap.players.find((p) => p.id === a.id)!;
  assert.equal(me.x, sx + 5);
  assert.equal(me.z, sz);
});

test("tick broadcasts a snapshot carrying every player", () => {
  const { room, clock } = makeRoom();
  const a = joinOk(room, "Anna");
  const b = joinOk(room, "Erik", "walker");
  clock.advance(500);
  const bx = b.player.x + 1;
  const bz = b.player.z - 2;
  assert.equal(room.onState(b.id, { x: bx, y: 0, z: bz, facing: 3, anim: "dance" }), true);

  const snap = room.tick();
  assert.equal(snap.t, "snapshot");
  assert.equal(snap.at, clock.now());
  assert.equal(snap.players.length, 2);
  const eb = snap.players.find((p) => p.id === b.id)!;
  assert.deepEqual(eb, { id: b.id, x: bx, y: 0, z: bz, f: 3, a: "dance" });
  for (const p of snap.players) {
    assert.deepEqual(Object.keys(p).sort(), ["a", "f", "id", "x", "y", "z"]);
  }
  // Everyone received it, including the sender of the state.
  assert.deepEqual(a.conn.of("snapshot")[0], snap);
  assert.deepEqual(b.conn.of("snapshot")[0], snap);
});

test("leave broadcasts left to the others and frees the name", () => {
  const { room } = makeRoom();
  const a = joinOk(room, "Anna");
  const b = joinOk(room, "Erik");
  assert.equal(room.leave(a.id), true);
  assert.equal(room.size, 1);
  assert.deepEqual(b.conn.of("left"), [{ t: "left", id: a.id }]);
  assert.equal(a.conn.of("left").length, 0);
  assert.equal(room.leave(a.id), false);
  // Messages from a departed id are ignored.
  assert.equal(room.onState(a.id, { x: 0, y: 0, z: 0, facing: 0, anim: "idle" }), false);
  assert.equal(room.onChat(a.id, "ghost"), false);
  assert.equal(joinOk(room, "Anna").player.name, "Anna");
  assert.equal(room.tick().players.length, 2);
});

test("a registered name is numbered for guests and kept for its account; welcome and joined say which", () => {
  const owned = new Set(["anna", "anna 2"]);
  const room = new Room("test", { nameOwned: (n) => owned.has(n.toLowerCase()) });

  // a guest asking for a registered name is pushed past every registered variant
  const guest = joinOk(room, "Anna");
  assert.equal(guest.player.name, "Anna 3");
  assert.equal(guest.player.account, false);
  const gw = guest.conn.of("welcome")[0]!;
  assert.equal(gw.name, "Anna 3");
  assert.equal(gw.account, false);

  // the account itself wears the name, and everyone hears it is an account
  const conn = new FakeConn();
  const res = room.join(conn, "Anna", "eve", { account: true });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error("unreachable");
  assert.equal(res.player.name, "Anna");
  assert.equal(res.player.account, true);
  assert.deepEqual(conn.of("welcome")[0]!.name, "Anna");
  assert.equal(conn.of("welcome")[0]!.account, true);
  const joined = guest.conn.of("joined")[0]!;
  assert.equal(joined.player.name, "Anna");
  assert.equal(joined.player.account, true);

  // the same account twice (two tabs) is numbered against those present only
  const conn2 = new FakeConn();
  const res2 = room.join(conn2, "Anna", "eve", { account: true });
  if (!res2.ok) throw new Error("unreachable");
  assert.equal(res2.player.name, "Anna 2");
  assert.equal(res2.player.account, true);

  // an unregistered name is untouched
  assert.equal(joinOk(room, "Erik").player.name, "Erik");
});

test("driving at road speed is broadcast with the model, walking keeps the foot limit", () => {
  const { room, clock } = makeRoom();
  const { id } = joinOk(room, "Mira");
  const pose = { x: 0, y: 1, z: 0, facing: 0, anim: "idle" as const };
  room.onState(id, pose);
  clock.advance(1000);
  assert.ok(room.onState(id, { ...pose, vehicle: "stad", x: 30 }));
  assert.equal(room.tick().players[0]!.vehicle, "stad");
  assert.equal(joinOk(room, "Leo").conn.of("welcome")[0]!.players[0]!.vehicle, "stad");
  clock.advance(1000);
  assert.equal(room.onState(id, { ...pose, vehicle: "stad", x: 100 }), false);
  assert.equal(room.get(id)!.x, 30);
  assert.ok(room.onState(id, { ...pose, x: 30 }));
  assert.equal(room.tick().players[0]!.vehicle, undefined);
  clock.advance(1000);
  assert.equal(room.onState(id, { ...pose, x: 60 }), false);
});
