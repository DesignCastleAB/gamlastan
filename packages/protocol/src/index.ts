// Shared wire protocol for the Gamla Stan presence server and client.
// Plain types and constants only: no runtime dependencies.

export const LOOKS = ["remy", "eve", "ch02", "ch04", "ch09", "walker"] as const;
export type Look = (typeof LOOKS)[number];

/** the first five are clips the figures carry; `wave` and `sit` are posed on the rig by hand (engine/actors/emotes.ts), and a client that has no pose for one shows the figure standing */
export const ANIMS = ["idle", "walk", "run", "jump", "dance", "wave", "sit"] as const;
export type Anim = (typeof ANIMS)[number];

/** Garage identifiers only. Local clients resolve models from their own catalogue. */
export const VEHICLES = ["porsche-911", "stad", "kombi"] as const;
const vehicleOk = (v: unknown) => v === undefined || (typeof v === "string" && (VEHICLES as readonly string[]).includes(v));

export interface PlayerState {
  vehicle?: string;
  id: string;
  name: string;
  look: Look;
  x: number;
  y: number;
  z: number;
  facing: number;
  anim: Anim;
  /** signed in: the name is the account's own, and no guest may wear it */
  account: boolean;
}

// client -> server
export type ClientMsg =
  /** `token` is a session from /auth/verify; with it the account's name replaces `name` */
  | { t: "join"; name: string; look: Look; token?: string }
  | { t: "state"; x: number; y: number; z: number; facing: number; anim: Anim; vehicle?: string }
  | { t: "chat"; text: string }
  | { t: "ping"; at: number };

export type SnapshotPlayer = { id: string; x: number; y: number; z: number; f: number; a: Anim; vehicle?: string };

export type ErrorReason = "full" | "bad-name" | "bad-look" | "bad-message" | "rate";

// server -> client
export type ServerMsg =
  /** `name` is what the room calls you (numbered or the account's), `account` whether a session was honoured */
  | { t: "welcome"; id: string; name: string; account: boolean; players: PlayerState[]; serverTime: number; spawn: { x: number; z: number } }
  | { t: "joined"; player: PlayerState }
  | { t: "left"; id: string }
  | { t: "snapshot"; at: number; players: SnapshotPlayer[] }
  | { t: "chat"; id: string; name: string; text: string; at: number }
  | { t: "pong"; at: number; serverTime: number }
  | { t: "error"; reason: ErrorReason };

export const LIMITS = {
  nameMin: 2,
  nameMax: 20,
  chatMax: 200,
  chatPerSecond: 1,
  chatPer10s: 5,
  statePerSecond: 30,
  maxSpeed: 12 /* m/s */,
  maxDriveSpeed: 43 /* m/s, including headroom above the fastest car at 130 km/h */,
  roomCap: 50,
  tickHz: 15,
  heartbeatMs: 10_000,
  dropAfterMs: 30_000,
};

// Stortorget's middle, metres, +x east, -z north
export const SPAWN = { x: 2, z: 4, jitter: 3 };

export function isLook(v: unknown): v is Look {
  return typeof v === "string" && (LOOKS as readonly string[]).includes(v);
}

export function isAnim(v: unknown): v is Anim {
  return typeof v === "string" && (ANIMS as readonly string[]).includes(v);
}

// Control characters (C0, DEL, C1) and Unicode line/paragraph separators.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

export function stripControl(raw: string): string {
  return raw.replace(CONTROL_RE, "");
}

// Letters (any script), marks (so combining accents survive), digits, space, - _ '
const NAME_RE = /^[\p{L}\p{M}\p{Nd} \-_']+$/u;

/** Trim, collapse whitespace, strip control chars, validate; null when invalid. */
export function sanitizeName(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const name = stripControl(raw).replace(/\s+/g, " ").trim();
  if (name.length < LIMITS.nameMin || name.length > LIMITS.nameMax) return null;
  if (!NAME_RE.test(name)) return null;
  return name;
}

/** Trim, strip control chars, clamp to chatMax; empty string when nothing is left. */
export function sanitizeChat(raw: string): string {
  if (typeof raw !== "string") return "";
  const text = stripControl(raw).replace(/\s+/g, " ").trim();
  return text.length > LIMITS.chatMax ? text.slice(0, LIMITS.chatMax) : text;
}

export function encode(msg: ClientMsg | ServerMsg): string {
  return JSON.stringify(msg);
}

type Rec = Record<string, unknown>;

const isObj = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function isPlayerState(v: unknown): v is PlayerState {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isLook(v.look) &&
    isNum(v.x) &&
    isNum(v.y) &&
    isNum(v.z) &&
    isNum(v.facing) &&
    isAnim(v.anim) && vehicleOk(v.vehicle) &&
    typeof v.account === "boolean"
  );
}

function isSnapshotPlayer(v: unknown): v is SnapshotPlayer {
  return isObj(v) && isStr(v.id) && isNum(v.x) && isNum(v.y) && isNum(v.z) && isNum(v.f) && isAnim(v.a) && vehicleOk(v.vehicle);
}

const ERROR_REASONS: readonly string[] = ["full", "bad-name", "bad-look", "bad-message", "rate"];

/** Validate the shape of a parsed object; returns it typed, or null. */
export function validate(v: unknown): ClientMsg | ServerMsg | null {
  if (!isObj(v) || !isStr(v.t)) return null;
  switch (v.t) {
    // client -> server
    case "join":
      if (!isStr(v.name) || !isLook(v.look)) return null;
      if (v.token !== undefined && !isStr(v.token)) return null;
      return isStr(v.token) ? { t: "join", name: v.name, look: v.look, token: v.token } : { t: "join", name: v.name, look: v.look };
    case "state":
      if (!vehicleOk(v.vehicle)) return null;
      return isNum(v.x) && isNum(v.y) && isNum(v.z) && isNum(v.facing) && isAnim(v.anim)
        ? { t: "state", x: v.x, y: v.y, z: v.z, facing: v.facing, anim: v.anim, ...(typeof v.vehicle === "string" ? { vehicle: v.vehicle } : {}) }
        : null;
    case "chat":
      if (!isStr(v.text)) return null;
      // Server-bound chat has only text; server-sent chat has id/name/at as well.
      if (isStr(v.id) && isStr(v.name) && isNum(v.at)) {
        return { t: "chat", id: v.id, name: v.name, text: v.text, at: v.at };
      }
      return { t: "chat", text: v.text };
    case "ping":
      return isNum(v.at) ? { t: "ping", at: v.at } : null;
    // server -> client
    case "welcome":
      return isStr(v.id) &&
        isStr(v.name) &&
        typeof v.account === "boolean" &&
        Array.isArray(v.players) &&
        v.players.every(isPlayerState) &&
        isNum(v.serverTime) &&
        isObj(v.spawn) &&
        isNum(v.spawn.x) &&
        isNum(v.spawn.z)
        ? {
            t: "welcome",
            id: v.id,
            name: v.name,
            account: v.account,
            players: v.players,
            serverTime: v.serverTime,
            spawn: { x: v.spawn.x, z: v.spawn.z },
          }
        : null;
    case "joined":
      return isPlayerState(v.player) ? { t: "joined", player: v.player } : null;
    case "left":
      return isStr(v.id) ? { t: "left", id: v.id } : null;
    case "snapshot":
      return isNum(v.at) && Array.isArray(v.players) && v.players.every(isSnapshotPlayer)
        ? { t: "snapshot", at: v.at, players: v.players }
        : null;
    case "pong":
      return isNum(v.at) && isNum(v.serverTime) ? { t: "pong", at: v.at, serverTime: v.serverTime } : null;
    case "error":
      return isStr(v.reason) && ERROR_REASONS.includes(v.reason)
        ? { t: "error", reason: v.reason as ErrorReason }
        : null;
    default:
      return null;
  }
}

/** Parse JSON text and validate its shape minimally; null for anything unexpected. */
export function decode(text: string): ClientMsg | ServerMsg | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return validate(parsed);
}
