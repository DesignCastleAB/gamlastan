// The account routes, JSON over the same http server the sockets upgrade on:
//   POST /auth/magic    {email, name, look}  -> {ok} (+ devLink in development)
//   POST /auth/verify   {token}              -> {token, user}
//   GET  /auth/me       Bearer token         -> {user}
//   POST /auth/signout  Bearer token         -> {ok}
//   POST /auth/profile  Bearer token {look}  -> {user}
// Bodies are capped at 4 KB; e-mails are masked in the log; tokens never reach it.

import type { IncomingMessage, ServerResponse } from "node:http";
import { isLook, sanitizeName, type Look } from "@gamlastan/protocol";
import type { Db } from "../db.js";
import { maskEmail, type MailTransport } from "./mail.js";
import { RateLimit } from "./ratelimit.js";
import { AuthStore, type User } from "./store.js";

export interface AuthOptions {
  db: Db;
  mail: MailTransport;
  /** hand the link back in the response (log transport, development only) */
  devLinks?: boolean;
  /** where the link points: `${clientOrigin}/?token=…` */
  clientOrigin?: string;
  /** allowed CORS origins; empty means `*` */
  origins?: string[];
  log?: (line: string) => void;
  now?: () => number;
}

export interface Auth {
  /** Answer an /auth/* request; false when the URL is not ours. */
  handle(req: IncomingMessage, res: ServerResponse): boolean;
  /** The account behind a session token, or null. */
  userBySession(token: string): User | null;
  /** True when an account owns this name. */
  nameOwned(name: string): boolean;
  /** Called when an account walks in, to remember its look. */
  setLook(userId: string, look: Look): void;
}

const BODY_MAX = 4096;
const TOO_BIG = Symbol("too-big");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX = 254;
const HOUR = 60 * 60 * 1000;

type Json = Record<string, unknown>;

export function createAuth(o: AuthOptions): Auth {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const store = new AuthStore(o.db, now);
  const origins = o.origins ?? [];
  const clientOrigin = (o.clientOrigin ?? "http://localhost:3200").replace(/\/+$/, "");
  const perEmail = new RateLimit(3, HOUR, now);
  const perIp = new RateLimit(20, HOUR, now);

  const cors = (req: IncomingMessage): Record<string, string> => {
    const h: Record<string, string> = {
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-max-age": "600",
      "cache-control": "no-store",
    };
    if (origins.length === 0) h["access-control-allow-origin"] = "*";
    else {
      const origin = req.headers.origin;
      if (origin && origins.includes(origin)) {
        h["access-control-allow-origin"] = origin;
        h["vary"] = "origin";
      }
    }
    return h;
  };

  const reply = (req: IncomingMessage, res: ServerResponse, status: number, body: Json) => {
    res.writeHead(status, { ...cors(req), "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const bearer = (req: IncomingMessage): string | null => {
    const h = req.headers.authorization;
    if (!h || !h.startsWith("Bearer ")) return null;
    const token = h.slice(7).trim();
    return token.length > 0 && token.length <= 128 ? token : null;
  };

  const ipOf = (req: IncomingMessage): string => {
    const fwd = req.headers["x-forwarded-for"];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
    return first || req.socket.remoteAddress || "?";
  };

  /** The JSON body, null when malformed, `TOO_BIG` past 4 KB (the rest is not read). */
  const readJson = (req: IncomingMessage): Promise<Json | null | typeof TOO_BIG> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (v: Json | null | typeof TOO_BIG) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      req.on("data", (c: Buffer) => {
        if (done) return;
        size += c.length;
        if (size > BODY_MAX) {
          finish(TOO_BIG);
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        try {
          const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          finish(typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : null);
        } catch {
          finish(null);
        }
      });
      req.on("error", () => finish(null));
    });

  const publicUser = (u: User) => ({ id: u.id, name: u.name, look: u.look });

  /** 413, then the socket goes: the rest of the body is never read. */
  const tooBig = (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(413, { ...cors(req), "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ error: "too-big" }), () => req.socket.destroy());
  };

  async function magic(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    if (body === TOO_BIG) return tooBig(req, res);
    if (!body) return reply(req, res, 400, { error: "bad-body" });
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > EMAIL_MAX || !EMAIL_RE.test(email)) return reply(req, res, 400, { error: "bad-email" });
    const name = typeof body.name === "string" ? sanitizeName(body.name) : null;
    if (name === null) return reply(req, res, 400, { error: "bad-name" });
    if (!isLook(body.look)) return reply(req, res, 400, { error: "bad-look" });

    const owner = store.userByName(name);
    const mine = store.userByEmail(email);
    if (owner && (!mine || owner.id !== mine.id)) return reply(req, res, 409, { error: "name-taken" });

    // both limits are checked before either is charged: a refusal costs nothing
    const ip = ipOf(req);
    if (!perIp.allows(ip) || !perEmail.allows(email)) return reply(req, res, 429, { error: "rate" });
    perIp.take(ip);
    perEmail.take(email);

    const token = store.createMagicLink({ email, name, look: body.look });
    const link = `${clientOrigin}/?token=${encodeURIComponent(token)}`;
    const subject = mine ? "Your way back into Gamla Stan" : `Keep the name ${name} in Gamla Stan`;
    const text = `Open this link to sign in as ${mine ? mine.name : name}:\n\n${link}\n\nIt works once, for fifteen minutes. If you did not ask for it, ignore this mail.`;
    const html = `<p>Open this link to sign in as <b>${escapeHtml(mine ? mine.name : name)}</b>:</p><p><a href="${link}">${link}</a></p><p>It works once, for fifteen minutes. If you did not ask for it, ignore this mail.</p>`;
    try {
      await o.mail.send({ to: email, subject, text, html });
    } catch (e) {
      log(`[auth] mail to ${maskEmail(email)} failed: ${e instanceof Error ? e.message : String(e)}`);
      return reply(req, res, 502, { error: "mail-failed" });
    }
    log(`[auth] magic link for ${maskEmail(email)} (${name})`);
    return reply(req, res, 200, o.devLinks ? { ok: true, devLink: link } : { ok: true });
  }

  async function verify(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    if (body === TOO_BIG) return tooBig(req, res);
    if (!body) return reply(req, res, 400, { error: "bad-body" });
    const token = typeof body.token === "string" ? body.token : "";
    if (!token || token.length > 128) return reply(req, res, 400, { error: "bad-token" });
    const link = store.consumeMagicLink(token);
    if (!link) return reply(req, res, 401, { error: "bad-link" });
    const user = store.userForEmail(link.email, link.name, link.look);
    const session = store.createSession(user.id);
    log(`[auth] ${maskEmail(link.email)} signed in as ${user.name}`);
    return reply(req, res, 200, { token: session, user: publicUser(user) });
  }

  function me(req: IncomingMessage, res: ServerResponse) {
    const token = bearer(req);
    const user = token ? store.userBySession(token) : null;
    if (!user) return reply(req, res, 401, { error: "unauthorized" });
    return reply(req, res, 200, { user: publicUser(user) });
  }

  function signout(req: IncomingMessage, res: ServerResponse) {
    const token = bearer(req);
    if (token) store.deleteSession(token);
    return reply(req, res, 200, { ok: true });
  }

  async function profile(req: IncomingMessage, res: ServerResponse) {
    const token = bearer(req);
    const user = token ? store.userBySession(token) : null;
    if (!user) return reply(req, res, 401, { error: "unauthorized" });
    const body = await readJson(req);
    if (body === TOO_BIG) return tooBig(req, res);
    if (!body) return reply(req, res, 400, { error: "bad-body" });
    if (!isLook(body.look)) return reply(req, res, 400, { error: "bad-look" });
    store.setLook(user.id, body.look);
    return reply(req, res, 200, { user: { ...publicUser(user), look: body.look } });
  }

  return {
    handle(req, res) {
      const path = (req.url ?? "").split("?")[0]!;
      if (!path.startsWith("/auth/")) return false;
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors(req));
        res.end();
        return true;
      }
      const route = `${req.method} ${path}`;
      const run = (p: Promise<void> | void) => {
        Promise.resolve(p).catch((e) => {
          log(`[auth] ${route} failed: ${e instanceof Error ? e.message : String(e)}`);
          if (!res.headersSent) reply(req, res, 500, { error: "server" });
        });
      };
      switch (route) {
        case "POST /auth/magic":
          run(magic(req, res));
          break;
        case "POST /auth/verify":
          run(verify(req, res));
          break;
        case "GET /auth/me":
          me(req, res);
          break;
        case "POST /auth/signout":
          signout(req, res);
          break;
        case "POST /auth/profile":
          run(profile(req, res));
          break;
        default:
          reply(req, res, 404, { error: "not-found" });
      }
      return true;
    },
    userBySession: (token) => store.userBySession(token),
    nameOwned: (name) => store.nameOwned(name),
    setLook: (userId, look) => store.setLook(userId, look),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
