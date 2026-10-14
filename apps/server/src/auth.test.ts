import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { decode, encode, type ClientMsg, type ServerMsg } from "@gamlastan/protocol";
import { startServer, type RunningServer } from "./main.js";
import { MAGIC_TTL_MS, SESSION_TTL_MS, type Mail, type MailTransport } from "./auth/index.js";

/** A transport that keeps every mail so a test can read the link out of it. */
class Outbox implements MailTransport {
  readonly kind = "test" as const;
  sent: Mail[] = [];
  fail = false;
  async send(mail: Mail) {
    if (this.fail) throw new Error("smtp down");
    this.sent.push(mail);
  }
}

function makeServer(extra: { devLinks?: boolean } = {}) {
  let t = 1_700_000_000_000;
  const clock = { now: () => t, advance: (ms: number) => (t += ms) };
  const outbox = new Outbox();
  const server = startServer({
    port: 0,
    log: () => {},
    dbPath: ":memory:",
    mail: outbox,
    devLinks: extra.devLinks ?? true,
    clientOrigin: "http://play.example",
    now: clock.now,
  });
  return { server, outbox, clock };
}

type Json = Record<string, unknown>;

async function post(server: RunningServer, path: string, body: unknown, token?: string): Promise<{ status: number; body: Json; headers: Headers }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Json, headers: res.headers };
}

async function get(server: RunningServer, path: string, token?: string): Promise<{ status: number; body: Json }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: (await res.json()) as Json };
}

/** The token out of a magic link, as the browser would read `?token=`. */
function tokenOf(link: string): string {
  const t = new URL(link).searchParams.get("token");
  assert.ok(t, `no token in ${link}`);
  return t;
}

/** magic -> verify, for a fresh address; returns the session. */
async function signUp(server: RunningServer, email: string, name: string, look = "eve"): Promise<{ token: string; user: Json }> {
  const m = await post(server, "/auth/magic", { email, name, look });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const v = await post(server, "/auth/verify", { token: tokenOf(m.body.devLink as string) });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return { token: v.body.token as string, user: v.body.user as Json };
}

function isServerMsg(m: ClientMsg | ServerMsg): m is ServerMsg {
  if (m.t === "join" || m.t === "state" || m.t === "ping") return false;
  if (m.t === "chat") return "id" in m;
  return true;
}

/** Open a socket, send `join`, and return the welcome (or the error). */
function joinWs(server: RunningServer, join: Extract<ClientMsg, { t: "join" }>): Promise<{ ws: WebSocket; msg: ServerMsg }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const timer = setTimeout(() => reject(new Error("no welcome")), 3000);
    ws.on("open", () => ws.send(encode(join)));
    ws.on("message", (data) => {
      const m = decode(data.toString());
      if (!m || !isServerMsg(m)) return;
      if (m.t === "welcome" || m.t === "error") {
        clearTimeout(timer);
        resolve({ ws, msg: m });
      }
    });
    ws.on("error", reject);
  });
}

const closed = (ws: WebSocket) => new Promise<void>((r) => (ws.once("close", () => r()), ws.close()));

test("auth: magic -> verify -> me, and join with the token names the player from the account", async () => {
  const { server: starting, outbox } = makeServer();
  const server = await starting;
  try {
    const m = await post(server, "/auth/magic", { email: "Anna@Example.se ", name: " Anna  Lund ", look: "eve" });
    assert.equal(m.status, 200);
    assert.equal(m.body.ok, true);
    assert.equal(m.headers.get("access-control-allow-origin"), "*");
    // the mail went out, to the lowercased address, carrying the same link the dev response does
    assert.equal(outbox.sent.length, 1);
    assert.equal(outbox.sent[0]!.to, "anna@example.se");
    assert.ok(outbox.sent[0]!.text.includes(m.body.devLink as string));
    assert.ok((m.body.devLink as string).startsWith("http://play.example/?token="));

    const v = await post(server, "/auth/verify", { token: tokenOf(m.body.devLink as string) });
    assert.equal(v.status, 200);
    const user = v.body.user as Json;
    assert.equal(user.name, "Anna Lund");
    assert.equal(user.look, "eve");
    assert.equal(typeof user.id, "string");
    const token = v.body.token as string;
    assert.ok(token.length >= 32);

    const me = await get(server, "/auth/me", token);
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.user, user);

    // the typed name is ignored; the account's is used, and account is true in welcome and joined
    const a = await joinWs(server, { t: "join", name: "Somebody Else", look: "remy", token });
    assert.equal(a.msg.t, "welcome");
    if (a.msg.t !== "welcome") throw new Error("unreachable");
    assert.equal(a.msg.name, "Anna Lund");
    assert.equal(a.msg.account, true);

    const b = await joinWs(server, { t: "join", name: "Erik", look: "walker" });
    assert.equal(b.msg.t, "welcome");
    if (b.msg.t !== "welcome") throw new Error("unreachable");
    assert.equal(b.msg.name, "Erik");
    assert.equal(b.msg.account, false);
    const anna = b.msg.players.find((p) => p.name === "Anna Lund");
    assert.ok(anna);
    assert.equal(anna.account, true);
    assert.equal(anna.look, "remy");

    // the look worn in was remembered on the account
    assert.equal(((await get(server, "/auth/me", token)).body.user as Json).look, "remy");

    // a second magic link for a known address signs into the same account, whatever name it carries
    const again = await signUp(server, "anna@example.se", "Anna Lund");
    assert.equal((again.user as Json).id, user.id);

    await closed(a.ws);
    await closed(b.ws);

    // sign out: the session is gone
    assert.equal((await post(server, "/auth/signout", {}, token)).status, 200);
    assert.equal((await get(server, "/auth/me", token)).status, 401);
    assert.equal((await get(server, "/auth/me")).status, 401);
    assert.equal((await get(server, "/auth/me", "nonsense")).status, 401);

    // a bad token on join makes a guest of it
    const c = await joinWs(server, { t: "join", name: "Stina", look: "ch02", token: "nonsense" });
    assert.equal(c.msg.t, "welcome");
    if (c.msg.t !== "welcome") throw new Error("unreachable");
    assert.equal(c.msg.name, "Stina");
    assert.equal(c.msg.account, false);
    await closed(c.ws);
  } finally {
    await server.close();
  }
});

test("auth: a guest cannot take a registered name, online or not; the owner keeps it", async () => {
  const { server: starting } = makeServer();
  const server = await starting;
  try {
    const anna = await signUp(server, "anna@example.se", "Anna");

    // the account is not in the room, yet the name is hers
    const g1 = await joinWs(server, { t: "join", name: "anna", look: "remy" });
    if (g1.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(g1.msg.name, "anna 2");
    assert.equal(g1.msg.account, false);
    await closed(g1.ws);

    // and when she is in it
    const a = await joinWs(server, { t: "join", name: "x", look: "eve", token: anna.token });
    if (a.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(a.msg.name, "Anna");
    const g2 = await joinWs(server, { t: "join", name: "Anna", look: "remy" });
    if (g2.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(g2.msg.name, "Anna 2");

    // "Anna 2" is registered too: the next guest is "Anna 3"
    await signUp(server, "other@example.se", "Anna 2");
    await closed(g2.ws);
    const g3 = await joinWs(server, { t: "join", name: "Anna", look: "remy" });
    if (g3.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(g3.msg.name, "Anna 3");

    // the same account in a second tab is numbered against itself only
    const a2 = await joinWs(server, { t: "join", name: "x", look: "eve", token: anna.token });
    if (a2.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(a2.msg.name, "Anna 2");
    assert.equal(a2.msg.account, true);

    await closed(a.ws);
    await closed(a2.ws);
    await closed(g3.ws);
  } finally {
    await server.close();
  }
});

test("auth: a registered name is refused to another address (409), kept for its owner, numbered on a race", async () => {
  const { server: starting } = makeServer();
  const server = await starting;
  try {
    await signUp(server, "anna@example.se", "Anna");
    const other = await post(server, "/auth/magic", { email: "erik@example.se", name: "Anna", look: "eve" });
    assert.equal(other.status, 409);
    assert.equal(other.body.error, "name-taken");
    assert.equal(other.body.devLink, undefined);

    const owner = await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" });
    assert.equal(owner.status, 200);

    // two strangers ask for the same free name; the second to verify gets a number
    const m1 = await post(server, "/auth/magic", { email: "p@example.se", name: "Pelle", look: "eve" });
    const m2 = await post(server, "/auth/magic", { email: "q@example.se", name: "Pelle", look: "eve" });
    assert.equal(m1.status, 200);
    assert.equal(m2.status, 200);
    const v1 = await post(server, "/auth/verify", { token: tokenOf(m1.body.devLink as string) });
    const v2 = await post(server, "/auth/verify", { token: tokenOf(m2.body.devLink as string) });
    assert.equal((v1.body.user as Json).name, "Pelle");
    assert.equal((v2.body.user as Json).name, "Pelle 2");
  } finally {
    await server.close();
  }
});

test("auth: expired, used and replaced links are rejected; sessions expire", async () => {
  const { server: starting, clock } = makeServer();
  const server = await starting;
  try {
    const m = await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" });
    const token = tokenOf(m.body.devLink as string);
    clock.advance(MAGIC_TTL_MS + 1);
    const late = await post(server, "/auth/verify", { token });
    assert.equal(late.status, 401);
    assert.equal(late.body.error, "bad-link");

    // a fresh one works once
    const m2 = await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" });
    const t2 = tokenOf(m2.body.devLink as string);
    assert.equal((await post(server, "/auth/verify", { token: t2 })).status, 200);
    assert.equal((await post(server, "/auth/verify", { token: t2 })).status, 401);

    // a newer link replaces the older one for the same address (an hour on, past the three-an-hour limit)
    clock.advance(60 * 60 * 1000);
    const m3 = await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" });
    clock.advance(1000);
    const m4 = await post(server, "/auth/magic", { email: "ANNA@example.se", name: "Anna", look: "eve" });
    assert.equal((await post(server, "/auth/verify", { token: tokenOf(m3.body.devLink as string) })).status, 401);
    const v4 = await post(server, "/auth/verify", { token: tokenOf(m4.body.devLink as string) });
    assert.equal(v4.status, 200);

    // the session lasts ninety days
    const session = v4.body.token as string;
    clock.advance(SESSION_TTL_MS - 2000);
    assert.equal((await get(server, "/auth/me", session)).status, 200);
    clock.advance(3000);
    assert.equal((await get(server, "/auth/me", session)).status, 401);
    const g = await joinWs(server, { t: "join", name: "Anna", look: "eve", token: session });
    if (g.msg.t !== "welcome") throw new Error("expected welcome");
    assert.equal(g.msg.name, "Anna 2");
    assert.equal(g.msg.account, false);
    await closed(g.ws);

    assert.equal((await post(server, "/auth/verify", { token: "" })).status, 400);
    assert.equal((await post(server, "/auth/verify", { token: 5 })).status, 400);
  } finally {
    await server.close();
  }
});

test("auth: rate limit of 3 links an hour per address, 20 per ip", async () => {
  const { server: starting, clock, outbox } = makeServer();
  const server = await starting;
  try {
    for (let i = 0; i < 3; i++) {
      assert.equal((await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" })).status, 200);
    }
    const fourth = await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" });
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.error, "rate");
    assert.equal(outbox.sent.length, 3);

    // other addresses from the same ip, until twenty in the hour: the refused one cost no ip slot
    for (let i = 0; i < 17; i++) {
      assert.equal((await post(server, "/auth/magic", { email: `p${i}@example.se`, name: `Person ${i}`, look: "eve" })).status, 200);
    }
    assert.equal((await post(server, "/auth/magic", { email: "z@example.se", name: "Zed", look: "eve" })).status, 429);

    clock.advance(60 * 60 * 1000 + 1);
    assert.equal((await post(server, "/auth/magic", { email: "anna@example.se", name: "Anna", look: "eve" })).status, 200);
  } finally {
    await server.close();
  }
});

test("auth: validation, body limit, profile, mail failure, cors from ORIGINS", async () => {
  const { server: starting, outbox } = makeServer();
  const server = await starting;
  try {
    const bad = async (body: unknown, error: string) => {
      const r = await post(server, "/auth/magic", body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, error);
    };
    await bad({ email: "not-an-address", name: "Anna", look: "eve" }, "bad-email");
    await bad({ email: "", name: "Anna", look: "eve" }, "bad-email");
    await bad({ email: "a@b.se", name: "<Anna>", look: "eve" }, "bad-name");
    await bad({ email: "a@b.se", name: "A", look: "eve" }, "bad-name");
    await bad({ email: "a@b.se", name: "Anna", look: "dragon" }, "bad-look");
    await bad("{not json", "bad-body");
    await bad("[]", "bad-body");
    assert.equal(outbox.sent.length, 0);

    const big = await post(server, "/auth/magic", { email: "a@b.se", name: "Anna", look: "eve", pad: "x".repeat(5000) });
    assert.equal(big.status, 413);

    const { token } = await signUp(server, "anna@example.se", "Anna");
    const p = await post(server, "/auth/profile", { look: "walker" }, token);
    assert.equal(p.status, 200);
    assert.equal((p.body.user as Json).look, "walker");
    assert.equal(((await get(server, "/auth/me", token)).body.user as Json).look, "walker");
    assert.equal((await post(server, "/auth/profile", { look: "dragon" }, token)).status, 400);
    assert.equal((await post(server, "/auth/profile", { look: "eve" })).status, 401);

    outbox.fail = true;
    const down = await post(server, "/auth/magic", { email: "erik@example.se", name: "Erik", look: "eve" });
    assert.equal(down.status, 502);
    assert.equal(down.body.error, "mail-failed");

    assert.equal((await get(server, "/auth/nothing")).status, 404);
  } finally {
    await server.close();
  }

  // with ORIGINS set, only a listed origin gets the CORS header, and no dev links go out
  const fenced = await startServer({
    port: 0,
    log: () => {},
    dbPath: ":memory:",
    mail: outbox,
    origins: ["https://gamlastan.example"],
    devLinks: false,
  });
  try {
    const base = `http://127.0.0.1:${fenced.port}`;
    const pre = await fetch(`${base}/auth/magic`, { method: "OPTIONS", headers: { origin: "https://gamlastan.example" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "https://gamlastan.example");
    assert.ok(pre.headers.get("access-control-allow-headers")?.includes("authorization"));
    const other = await fetch(`${base}/auth/magic`, { method: "OPTIONS", headers: { origin: "https://evil.example" } });
    assert.equal(other.headers.get("access-control-allow-origin"), null);

    outbox.fail = false;
    const m = await fetch(`${base}/auth/magic`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "anna@example.se", name: "Anna", look: "eve" }),
    });
    assert.equal(m.status, 200);
    const body = (await m.json()) as Json;
    assert.equal(body.ok, true);
    assert.equal(body.devLink, undefined);
    assert.ok(outbox.sent[outbox.sent.length - 1]!.text.includes("http://localhost:3200/?token="));
  } finally {
    await fenced.close();
  }
});
