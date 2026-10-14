import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { decode, encode, type ClientMsg, type ServerMsg } from "@gamlastan/protocol";
import { startServer } from "./main.js";

function isServerMsg(m: ClientMsg | ServerMsg): m is ServerMsg {
  if (m.t === "join" || m.t === "state" || m.t === "ping") return false;
  if (m.t === "chat") return "id" in m;
  return true;
}

/** A real ws client that queues decoded server messages and lets a test await one. */
class Client {
  ws: WebSocket;
  private queue: ServerMsg[] = [];
  private waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];
  closed: Promise<{ code: number; reason: string }>;

  constructor(url: string, origin?: string) {
    this.ws = new WebSocket(url, origin ? { headers: { origin } } : {});
    this.ws.on("message", (data) => {
      const raw = decode(data.toString());
      if (!raw || !isServerMsg(raw)) return;
      const msg = raw;
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(msg);
      else this.queue.push(msg);
    });
    this.closed = new Promise((resolve) => {
      this.ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
      this.ws.on("error", () => {});
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
    });
  }

  send(msg: ClientMsg) {
    this.ws.send(encode(msg));
  }

  next<T extends ServerMsg["t"]>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, timeoutMs = 3000) {
    type M = Extract<ServerMsg, { t: T }>;
    const match = (m: ServerMsg): m is M => m.t === t && pred(m as M);
    const i = this.queue.findIndex(match);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0] as M);
    return new Promise<M>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}`)), timeoutMs);
      this.waiters.push({
        pred: match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as M);
        },
      });
    });
  }

  close() {
    this.ws.close();
    return this.closed;
  }
}

test("integration: two clients join, state shows up in the other's snapshot, health answers", async () => {
  const server = await startServer({ port: 0, log: () => {}, dbPath: ":memory:" });
  const url = `ws://127.0.0.1:${server.port}`;
  try {
    const a = new Client(url);
    const b = new Client(url);
    await Promise.all([a.open(), b.open()]);

    a.send({ t: "join", name: "Anna", look: "remy" });
    const wa = await a.next("welcome");
    assert.deepEqual(wa.players, []);

    b.send({ t: "join", name: "Anna", look: "walker" });
    const wb = await b.next("welcome");
    assert.equal(wb.players.length, 1);
    assert.equal(wb.players[0]!.id, wa.id);

    const joined = await a.next("joined");
    assert.equal(joined.player.id, wb.id);
    assert.equal(joined.player.name, "Anna 2");

    // Anna moves a little; Anna 2 should see it in a snapshot.
    const x = wa.spawn.x + 1.5;
    const z = wa.spawn.z - 0.5;
    a.send({ t: "state", x, y: 0, z, facing: 1.25, anim: "walk" });
    const snap = await b.next("snapshot", (m) => {
      const p = m.players.find((q) => q.id === wa.id);
      return p !== undefined && p.x === x && p.z === z;
    });
    const seen = snap.players.find((p) => p.id === wa.id)!;
    assert.deepEqual(seen, { id: wa.id, x, y: 0, z, f: 1.25, a: "walk" });
    assert.ok(snap.players.some((p) => p.id === wb.id));

    // Chat reaches both; ping is answered.
    b.send({ t: "chat", text: "hej Anna" });
    const [ca, cb] = await Promise.all([a.next("chat"), b.next("chat")]);
    assert.equal(ca.text, "hej Anna");
    assert.equal(ca.name, "Anna 2");
    assert.equal(cb.id, wb.id);
    a.send({ t: "ping", at: 42 });
    const pong = await a.next("pong");
    assert.equal(pong.at, 42);

    // /health
    const res = await fetch(`http://127.0.0.1:${server.port}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = (await res.json()) as { ok: boolean; players: number; uptime: number };
    assert.equal(body.ok, true);
    assert.equal(body.players, 2);
    assert.equal(typeof body.uptime, "number");

    // Leaving is broadcast.
    await b.close();
    const left = await a.next("left");
    assert.equal(left.id, wb.id);
    await a.close();
  } finally {
    await server.close();
  }
});

test("integration: a socket that does not join in time, or sends junk first, is closed", async () => {
  const server = await startServer({ port: 0, joinTimeoutMs: 200, log: () => {}, dbPath: ":memory:" });
  const url = `ws://127.0.0.1:${server.port}`;
  try {
    const silent = new Client(url);
    await silent.open();
    const { code } = await silent.closed;
    assert.equal(code, 4000);

    const junk = new Client(url);
    await junk.open();
    junk.send({ t: "chat", text: "before joining" });
    const err = await junk.next("error");
    assert.equal(err.reason, "bad-message");
    assert.equal((await junk.closed).code, 4001);

    const badLook = new Client(url);
    await badLook.open();
    badLook.ws.send(JSON.stringify({ t: "join", name: "Anna", look: "dragon" }));
    assert.equal((await badLook.next("error")).reason, "bad-message"); // fails decode: not a Look
    assert.equal((await badLook.closed).code, 4001);

    const badName = new Client(url);
    await badName.open();
    badName.send({ t: "join", name: "x", look: "eve" });
    assert.equal((await badName.next("error")).reason, "bad-name");
    assert.equal((await badName.closed).code, 4002);
  } finally {
    await server.close();
  }
});

test("integration: ORIGINS restricts upgrades", async () => {
  const server = await startServer({ port: 0, origins: ["https://gamlastan.example"], log: () => {}, dbPath: ":memory:" });
  const url = `ws://127.0.0.1:${server.port}`;
  try {
    const ok = new Client(url, "https://gamlastan.example");
    await ok.open();
    await ok.close();

    const bad = new Client(url, "https://evil.example");
    await assert.rejects(bad.open());
  } finally {
    await server.close();
  }
});
