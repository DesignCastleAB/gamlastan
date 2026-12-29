import { decode, encode, LIMITS, type Anim, type ClientMsg, type Look, type PlayerState, type SnapshotPlayer } from "@gamlastan/protocol";

/**
 * The client side of the presence server (apps/server): one socket, joined
 * with the player's name and look, that hands back who is in the room,
 * where everyone is fifteen times a second, and what was said.
 *
 * It reconnects by itself after an unexpected close — 1, 2, 4, 8, then 15 s
 * between tries — rejoining with the same name and look, and gives up only
 * when the server turns the player away (`full`, `bad-name`) or when `close`
 * is called. A `ping` goes every 10 s; the `pong`s keep a smoothed estimate
 * of the server's clock (`serverNow`), which times the snapshots.
 */
export type PresenceStatus =
  /** a socket is on its way (the first one, or one after a drop) */
  | "connecting"
  | "online"
  /** the room is full: not retried */
  | "full"
  /** the name was refused: not retried */
  | "bad-name"
  /** the server could not be reached (again); a retry is still scheduled */
  | "error"
  /** closed by us */
  | "closed";

export interface PresenceOptions {
  /** `ws://…`; `presenceUrl()` picks one from the environment when omitted */
  url?: string;
  name: string;
  look: Look;
  /** a session from /auth/verify: the server then names the player after the account */
  token?: string;
  /** `name` is what the room calls this player: the one sent, numbered, or the account's */
  onWelcome(w: { id: string; name: string; account: boolean; players: PlayerState[]; spawn: { x: number; z: number } }): void;
  /** the whole roster, after someone joined or left */
  onPlayers(players: PlayerState[]): void;
  onSnapshot(players: SnapshotPlayer[], at: number): void;
  onChat(m: { id: string; name: string; text: string; at: number }): void;
  onStatus(status: PresenceStatus, attempt: number): void;
}

export interface Presence {
  sendState(s: { x: number; y: number; z: number; facing: number; anim: Anim; vehicle?: string }): void;
  sendChat(text: string): void;
  /** the server's clock, as near as the pings can tell; ours until the first pong */
  serverNow(): number;
  /** this player's id in the room, once welcomed */
  readonly id: string | null;
  close(): void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
/** failures in a row before the status says `error` (the first drop reads as `connecting`) */
const ERROR_AFTER = 2;

/** The presence server's URL for this page: the environment's, or this host on :4100. */
export function presenceUrl(): string {
  const env = process.env.NEXT_PUBLIC_PRESENCE_URL;
  if (env) return env;
  if (typeof location === "undefined") return "ws://localhost:4100";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.hostname}:4100`;
}

export function connectPresence(o: PresenceOptions): Presence {
  const url = o.url ?? presenceUrl();
  let ws: WebSocket | null = null;
  let id: string | null = null;
  let players = new Map<string, PlayerState>();
  let attempt = 0;
  let stopped = false;
  /** the server rejected the join: no retry */
  let refused = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let pinger: ReturnType<typeof setInterval> | null = null;
  /** server time minus Date.now(), smoothed over the pongs */
  let offset = 0;
  let offsetSet = false;

  const status = (s: PresenceStatus) => o.onStatus(s, attempt);

  const send = (msg: ClientMsg) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode(msg));
  };

  const ping = () => send({ t: "ping", at: Date.now() });

  const stopPinging = () => {
    if (pinger) clearInterval(pinger);
    pinger = null;
  };

  const scheduleRetry = () => {
    if (stopped || refused || retry) return;
    const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
    attempt++;
    retry = setTimeout(() => {
      retry = null;
      open();
    }, wait);
  };

  const open = () => {
    if (stopped || refused) return;
    status(attempt >= ERROR_AFTER ? "error" : "connecting");
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      scheduleRetry();
      return;
    }
    ws = socket;
    socket.onopen = () => {
      if (socket !== ws) return;
      socket.send(encode(o.token ? { t: "join", name: o.name, look: o.look, token: o.token } : { t: "join", name: o.name, look: o.look }));
    };
    socket.onmessage = (e) => {
      if (socket !== ws || typeof e.data !== "string") return;
      const msg = decode(e.data);
      if (!msg) return;
      switch (msg.t) {
        case "welcome":
          id = msg.id;
          attempt = 0;
          players = new Map(msg.players.map((p) => [p.id, p]));
          stopPinging();
          pinger = setInterval(ping, LIMITS.heartbeatMs);
          ping();
          status("online");
          o.onWelcome({ id: msg.id, name: msg.name, account: msg.account, players: msg.players, spawn: msg.spawn });
          break;
        case "joined":
          players.set(msg.player.id, msg.player);
          o.onPlayers([...players.values()]);
          break;
        case "left":
          players.delete(msg.id);
          o.onPlayers([...players.values()]);
          break;
        case "snapshot":
          // the roster's own copy of where everyone is, for whoever asks for it between snapshots
          for (const p of msg.players) {
            const known = players.get(p.id);
            if (known) {
              known.x = p.x;
              known.y = p.y;
              known.z = p.z;
              known.facing = p.f;
              known.anim = p.a;
              known.vehicle = p.vehicle;
            }
          }
          o.onSnapshot(msg.players, msg.at);
          break;
        case "chat":
          // a server-sent chat carries who said it; the client-bound shape never arrives here
          if ("id" in msg) o.onChat({ id: msg.id, name: msg.name, text: msg.text, at: msg.at });
          break;
        case "pong": {
          // the server's clock, taken at the middle of the round trip
          const now = Date.now();
          const est = msg.serverTime - (now + msg.at) / 2;
          if (!offsetSet) {
            offset = est;
            offsetSet = true;
          } else offset += (est - offset) * 0.2;
          break;
        }
        case "error":
          if (msg.reason === "full" || msg.reason === "bad-name") {
            refused = true;
            status(msg.reason);
          }
          break;
        default:
          break;
      }
    };
    socket.onclose = (e) => {
      if (socket !== ws) return;
      ws = null;
      id = null;
      stopPinging();
      if (stopped) return;
      // the server's own refusals arrive as a close too (4002 + reason), should the error message have been lost
      if (e.code === 4002 && (e.reason === "full" || e.reason === "bad-name")) {
        refused = true;
        status(e.reason);
        return;
      }
      if (refused) return;
      scheduleRetry();
    };
    socket.onerror = () => {
      // the close event follows, and the retry with it
    };
  };

  open();

  return {
    sendState: (s) => send({ t: "state", x: s.x, y: s.y, z: s.z, facing: s.facing, anim: s.anim, vehicle: s.vehicle }),
    sendChat: (text) => send({ t: "chat", text }),
    serverNow: () => Date.now() + offset,
    get id() {
      return id;
    },
    close() {
      stopped = true;
      if (retry) clearTimeout(retry);
      retry = null;
      stopPinging();
      const s = ws;
      ws = null;
      id = null;
      s?.close(1000, "bye");
      status("closed");
    },
  };
}
