// Presence server: one http server for /health, one WebSocketServer for players.
// Rooms live in a Map so adding a second one later is a one-liner.

import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { LIMITS, decode, encode, type ServerMsg } from "@gamlastan/protocol";
import { Room, type Conn } from "./room.js";
import { openDb, type Db } from "./db.js";
import { createAuth, mailFromEnv, type Auth, type MailTransport } from "./auth/index.js";

export interface ServerOptions {
  port?: number;
  /** Allowed Origin headers (sockets and /auth CORS); empty/undefined means any. */
  origins?: string[];
  /** Milliseconds a fresh socket may wait before sending `join`. */
  joinTimeoutMs?: number;
  log?: (line: string) => void;
  /** SQLite file; `":memory:"` for tests. Default: `DATA_DIR/gamlastan.sqlite`. */
  dbPath?: string;
  /** How magic links go out; default from the environment (see auth/mail.ts). */
  mail?: MailTransport;
  /** Hand magic links back in the /auth/magic response (development). */
  devLinks?: boolean;
  /** Where magic links point; default `CLIENT_ORIGIN` or http://localhost:3200. */
  clientOrigin?: string;
  /** Clock for the auth tables' expiries; injectable for tests. */
  now?: () => number;
}

export interface RunningServer {
  port: number;
  http: Server;
  wss: WebSocketServer;
  rooms: Map<string, Room>;
  db: Db;
  auth: Auth;
  close(): Promise<void>;
}

const DEFAULT_ROOM = "gamla-stan";

interface Session {
  ws: WebSocket;
  room: Room;
  id: string | null;
  lastSeen: number;
  joinTimer: NodeJS.Timeout | null;
}

function parseOrigins(env: string | undefined): string[] {
  return (env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const origins = opts.origins ?? [];
  const joinTimeoutMs = opts.joinTimeoutMs ?? 5000;
  const startedAt = Date.now();

  const db = openDb(opts.dbPath);
  const fromEnv = opts.mail ? null : mailFromEnv(process.env, log);
  const auth = createAuth({
    db,
    mail: opts.mail ?? fromEnv!.mail,
    devLinks: opts.devLinks ?? fromEnv?.devLinks ?? false,
    clientOrigin: opts.clientOrigin ?? process.env.CLIENT_ORIGIN,
    origins,
    log,
    now: opts.now,
  });

  const rooms = new Map<string, Room>();
  rooms.set(DEFAULT_ROOM, new Room(DEFAULT_ROOM, { log, nameOwned: (name) => auth.nameOwned(name) }));

  const playersOnline = () => [...rooms.values()].reduce((n, r) => n + r.size, 0);

  const http = createHttpServer((req, res) => {
    if (auth.handle(req, res)) return;
    if (req.method === "GET" && (req.url === "/health" || req.url?.startsWith("/health?"))) {
      const body = JSON.stringify({
        ok: true,
        players: playersOnline(),
        uptime: Math.round((Date.now() - startedAt) / 1000),
      });
      res.writeHead(200, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });

  const wss = new WebSocketServer({
    server: http,
    maxPayload: 4096,
    verifyClient: (info: { origin: string; req: IncomingMessage }) => {
      if (origins.length === 0) return true;
      return origins.includes(info.origin);
    },
  });

  const sessions = new Set<Session>();

  wss.on("connection", (ws) => {
    const room = rooms.get(DEFAULT_ROOM)!;
    const session: Session = { ws, room, id: null, lastSeen: Date.now(), joinTimer: null };
    sessions.add(session);

    const send = (msg: ServerMsg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(encode(msg));
    };
    const conn: Conn = { send, close: () => ws.close() };

    session.joinTimer = setTimeout(() => {
      if (session.id === null) ws.close(4000, "join timeout");
    }, joinTimeoutMs);

    ws.on("pong", () => {
      session.lastSeen = Date.now();
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      session.lastSeen = Date.now();
      if (isBinary) {
        send({ t: "error", reason: "bad-message" });
        return;
      }
      const msg = decode(data.toString());
      if (msg === null) {
        send({ t: "error", reason: "bad-message" });
        if (session.id === null) ws.close(4001, "bad join");
        return;
      }

      if (session.id === null) {
        if (msg.t !== "join") {
          send({ t: "error", reason: "bad-message" });
          ws.close(4001, "join first");
          return;
        }
        // A session token makes this an account: its own name, whatever was typed, and its look remembered.
        const user = msg.token ? auth.userBySession(msg.token) : null;
        const result = user ? room.join(conn, user.name, msg.look, { account: true }) : room.join(conn, msg.name, msg.look);
        if (result.ok && user && user.look !== msg.look) auth.setLook(user.id, msg.look);
        if (!result.ok) {
          ws.close(4002, result.reason);
          return;
        }
        session.id = result.player.id;
        if (session.joinTimer) clearTimeout(session.joinTimer);
        session.joinTimer = null;
        return;
      }

      switch (msg.t) {
        case "state":
          room.onState(session.id, msg);
          break;
        case "chat":
          room.onChat(session.id, msg.text);
          break;
        case "ping":
          send({ t: "pong", at: msg.at, serverTime: Date.now() });
          break;
        case "join":
          // Already joined; ignore the duplicate rather than renaming mid-session.
          break;
        default:
          // A server->client shape arriving from a client is nonsense.
          send({ t: "error", reason: "bad-message" });
      }
    });

    ws.on("close", () => {
      sessions.delete(session);
      if (session.joinTimer) clearTimeout(session.joinTimer);
      if (session.id !== null) room.leave(session.id);
    });

    ws.on("error", () => {
      // The close event follows; nothing else to do here.
    });
  });

  // Heartbeat: ws-level ping every heartbeatMs, terminate anything silent for dropAfterMs.
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const s of sessions) {
      if (now - s.lastSeen > LIMITS.dropAfterMs) {
        s.ws.terminate();
        continue;
      }
      if (s.ws.readyState === WebSocket.OPEN) s.ws.ping();
    }
  }, LIMITS.heartbeatMs);

  // Snapshot tick per room.
  const ticker = setInterval(() => {
    for (const room of rooms.values()) {
      if (room.size > 0) room.tick();
    }
  }, Math.round(1000 / LIMITS.tickHz));

  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port ?? 0, () => {
      http.off("error", reject);
      const addr = http.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      log(
        `[server] listening on :${port}` +
          (origins.length ? ` (origins: ${origins.join(", ")})` : "") +
          ` (db: ${opts.dbPath ?? "default"}, mail: ${opts.mail?.kind ?? fromEnv?.mail.kind})`,
      );
      resolve({
        port,
        http,
        wss,
        rooms,
        db,
        auth,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            clearInterval(ticker);
            for (const s of sessions) s.ws.terminate();
            wss.close(() =>
              http.close(() => {
                db.close();
                done();
              }),
            );
          }),
      });
    });
  });
}

const isMain = (() => {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
})();

if (isMain) {
  const port = Number(process.env.PORT ?? 4100);
  startServer({ port, origins: parseOrigins(process.env.ORIGINS) })
    .then((server) => {
      const stop = () => {
        console.log("[server] shutting down");
        server.close().then(() => process.exit(0));
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    })
    .catch((err) => {
      console.error("[server] failed to start", err);
      process.exit(1);
    });
}
