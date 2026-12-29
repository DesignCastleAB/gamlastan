// Room: pure presence logic, independent of websockets. Everything that touches the
// network goes through the Conn interface so tests can use fakes.

import { randomBytes } from "node:crypto";
import {
  LIMITS,
  SPAWN,
  isLook,
  sanitizeChat,
  sanitizeName,
  type Anim,
  type ErrorReason,
  type Look,
  type PlayerState,
  type ServerMsg,
  type SnapshotPlayer,
} from "@gamlastan/protocol";

export interface Conn {
  send(msg: ServerMsg): void;
  close(): void;
}

export type JoinResult =
  | { ok: true; player: PlayerState; spawn: { x: number; z: number } }
  | { ok: false; reason: ErrorReason };

export interface StateMsg {
  vehicle?: string;
  x: number;
  y: number;
  z: number;
  facing: number;
  anim: Anim;
}

export interface RoomOptions {
  /** Clock in ms; injectable for tests. */
  now?: () => number;
  /** Uniform random in [0, 1); injectable for tests. */
  random?: () => number;
  /** Called once per join/leave with a human-readable line. */
  log?: (line: string) => void;
  /**
   * True when an account owns this name (case-insensitively): a guest asking
   * for it is numbered instead, so nobody walks around as someone registered.
   */
  nameOwned?: (name: string) => boolean;
}

export interface JoinOptions {
  /** the name is an account's own, verified by the caller: it is never given to a guest */
  account?: boolean;
}

interface Entry {
  state: PlayerState;
  conn: Conn;
  /** Timestamps of recently accepted-or-rejected state messages (sliding 1 s window). */
  stateTimes: number[];
  /** Position and time of the last accepted state update, for the speed check. */
  anchored: boolean;
  lastX: number;
  lastZ: number;
  lastAt: number;
  /** Timestamps of recently accepted chat messages (sliding 10 s window). */
  chatTimes: number[];
}

export class Room {
  readonly name: string;
  private readonly players = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  private readonly nameOwned: (name: string) => boolean;

  constructor(name: string, opts: RoomOptions = {}) {
    this.name = name;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.log = opts.log ?? (() => {});
    this.nameOwned = opts.nameOwned ?? (() => false);
  }

  get size(): number {
    return this.players.size;
  }

  has(id: string): boolean {
    return this.players.has(id);
  }

  get(id: string): PlayerState | undefined {
    return this.players.get(id)?.state;
  }

  list(): PlayerState[] {
    return [...this.players.values()].map((e) => ({ ...e.state }));
  }

  /**
   * Admit a connection. On success the conn receives `welcome` and everyone else
   * receives `joined`. On failure the conn receives `error` and nothing is broadcast;
   * the caller decides whether to close it.
   *
   * A guest's name is numbered when someone present has it or an account owns
   * it; an account's name (`opts.account`) is numbered only against those
   * present, which is the same account in a second tab, or a guest who took
   * the name before it was registered.
   */
  join(conn: Conn, rawName: string, look: string, opts: JoinOptions = {}): JoinResult {
    if (this.players.size >= LIMITS.roomCap) return this.reject(conn, "full");
    const base = sanitizeName(rawName);
    if (base === null) return this.reject(conn, "bad-name");
    if (!isLook(look)) return this.reject(conn, "bad-look");
    const account = opts.account === true;

    const name = this.uniqueName(base, account);
    const id = this.newId();
    const spawn = this.spawnPoint();
    const at = this.now();
    const state: PlayerState = { id, name, look: look as Look, x: spawn.x, y: 0, z: spawn.z, facing: 0, anim: "idle", account };

    const others = this.list();
    this.players.set(id, {
      state,
      conn,
      stateTimes: [],
      anchored: false,
      lastX: spawn.x,
      lastZ: spawn.z,
      lastAt: at,
      chatTimes: [],
    });

    conn.send({ t: "welcome", id, name, account, players: others, serverTime: at, spawn });
    this.broadcast({ t: "joined", player: { ...state } }, id);
    this.log(`[${this.name}] ${name} joined${account ? " (account)" : ""} (${this.players.size} online)`);
    return { ok: true, player: { ...state }, spawn };
  }

  /** Remove a player and tell everyone else. Does not close the conn. */
  leave(id: string): boolean {
    const entry = this.players.get(id);
    if (!entry) return false;
    this.players.delete(id);
    this.broadcast({ t: "left", id });
    this.log(`[${this.name}] ${entry.state.name} left (${this.players.size} online)`);
    return true;
  }

  /**
   * Apply a state update. Rate-limited to statePerSecond (extra messages are dropped
   * silently); if the implied xz speed since the last accepted update exceeds maxSpeed
   * the position is kept and only facing/anim/y are taken.
   * Returns true when the position was accepted.
   */
  onState(id: string, msg: StateMsg): boolean {
    const entry = this.players.get(id);
    if (!entry) return false;
    const at = this.now();

    const times = entry.stateTimes;
    while (times.length && at - times[0]! >= 1000) times.shift();
    if (times.length >= LIMITS.statePerSecond) return false;
    times.push(at);

    // The first update after join is the client's own starting point and anchors the
    // speed check; the server-chosen spawn is a suggestion, not a position the client
    // has necessarily adopted yet.
    const dt = Math.max((at - entry.lastAt) / 1000, 1 / LIMITS.statePerSecond);
    const dist = Math.hypot(msg.x - entry.lastX, msg.z - entry.lastZ);
    const speedLimit = msg.vehicle ? LIMITS.maxDriveSpeed : LIMITS.maxSpeed;
    const tooFast = entry.anchored && dist / dt > speedLimit;

    entry.state.facing = msg.facing;
    entry.state.anim = msg.anim;
    entry.state.y = msg.y;
    if (tooFast) return false;

    if (msg.vehicle) entry.state.vehicle = msg.vehicle;
    else delete entry.state.vehicle;
    entry.anchored = true;
    entry.state.x = msg.x;
    entry.state.z = msg.z;
    entry.lastX = msg.x;
    entry.lastZ = msg.z;
    entry.lastAt = at;
    return true;
  }

  /**
   * Broadcast a chat line from `id`. Over the per-second or per-10 s limit the sender
   * alone gets `{t:"error",reason:"rate"}`. Empty text (after sanitising) is dropped.
   * Returns true when the line was broadcast.
   */
  onChat(id: string, rawText: string): boolean {
    const entry = this.players.get(id);
    if (!entry) return false;
    const text = sanitizeChat(rawText);
    if (text.length === 0) return false;
    const at = this.now();

    const times = entry.chatTimes;
    while (times.length && at - times[0]! >= 10_000) times.shift();
    const lastSecond = times.filter((t) => at - t < 1000).length;
    if (lastSecond >= LIMITS.chatPerSecond || times.length >= LIMITS.chatPer10s) {
      entry.conn.send({ t: "error", reason: "rate" });
      return false;
    }
    times.push(at);

    this.broadcast({ t: "chat", id, name: entry.state.name, text, at });
    return true;
  }

  /** Build the snapshot of every player, send it to everyone, and return it. */
  tick(): ServerMsg & { t: "snapshot" } {
    const players: SnapshotPlayer[] = [];
    for (const { state } of this.players.values()) {
      players.push({ id: state.id, x: state.x, y: state.y, z: state.z, f: state.facing, a: state.anim, ...(state.vehicle ? { vehicle: state.vehicle } : {}) });
    }
    const msg = { t: "snapshot" as const, at: this.now(), players };
    this.broadcast(msg);
    return msg;
  }

  private broadcast(msg: ServerMsg, except?: string): void {
    for (const [id, entry] of this.players) {
      if (id === except) continue;
      try {
        entry.conn.send(msg);
      } catch {
        // A dead socket is reaped by its own close handler; never let one break the loop.
      }
    }
  }

  private reject(conn: Conn, reason: ErrorReason): JoinResult {
    conn.send({ t: "error", reason });
    return { ok: false, reason };
  }

  private uniqueName(base: string, account: boolean): string {
    const present = new Set([...this.players.values()].map((e) => e.state.name.toLowerCase()));
    const taken = (candidate: string) => present.has(candidate.toLowerCase()) || (!account && this.nameOwned(candidate));
    if (!taken(base)) return base;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const stem = base.slice(0, LIMITS.nameMax - suffix.length).trimEnd();
      const candidate = `${stem}${suffix}`;
      if (!taken(candidate)) return candidate;
    }
  }

  private newId(): string {
    for (;;) {
      const id = randomBytes(6).toString("base64url");
      if (!this.players.has(id)) return id;
    }
  }

  private spawnPoint(): { x: number; z: number } {
    const j = SPAWN.jitter;
    const x = SPAWN.x + (this.random() * 2 - 1) * j;
    const z = SPAWN.z + (this.random() * 2 - 1) * j;
    return { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 };
  }
}
