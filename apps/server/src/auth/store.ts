// Accounts on disk: users, their e-mail, sessions and magic links. Tokens are
// random bytes the client keeps; only their sha256 is stored, so a copy of the
// database signs nobody in.

import { createHash, randomBytes } from "node:crypto";
import { LIMITS, type Look } from "@gamlastan/protocol";
import type { Db } from "../db.js";

export interface User {
  id: string;
  name: string;
  look: Look;
}

export interface MagicLink {
  email: string;
  name: string;
  look: Look;
}

export const MAGIC_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

interface UserRow {
  id: string;
  name: string;
  look: string;
}

export class AuthStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  userByEmail(email: string): User | null {
    const row = this.db
      .prepare("SELECT u.id, u.name, u.look FROM emails e JOIN users u ON u.id = e.user_id WHERE e.email = ?")
      .get(email) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  userByName(name: string): User | null {
    const row = this.db.prepare("SELECT id, name, look FROM users WHERE name = ?").get(name) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  userById(id: string): User | null {
    const row = this.db.prepare("SELECT id, name, look FROM users WHERE id = ?").get(id) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  /** True when some account owns this name (case-insensitively). */
  nameOwned(name: string): boolean {
    return this.db.prepare("SELECT 1 FROM users WHERE name = ?").get(name) !== undefined;
  }

  /**
   * Make a link for this address, replacing any live one. Returns the raw token:
   * the only time it exists outside the mail.
   */
  createMagicLink(link: MagicLink): string {
    const token = newToken();
    const at = this.now();
    this.db.prepare("DELETE FROM magic_links WHERE email = ? AND used_at IS NULL").run(link.email);
    this.db
      .prepare("INSERT INTO magic_links (token_hash, email, name, look, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(hashToken(token), link.email, link.name, link.look, at, at + MAGIC_TTL_MS);
    return token;
  }

  /** Burn a link and hand back what it carried; null when unknown, used or expired. */
  consumeMagicLink(token: string): MagicLink | null {
    const at = this.now();
    const hash = hashToken(token);
    const row = this.db
      .prepare("SELECT email, name, look, expires_at, used_at FROM magic_links WHERE token_hash = ?")
      .get(hash) as { email: string; name: string; look: string; expires_at: number; used_at: number | null } | undefined;
    if (!row || row.used_at !== null || row.expires_at <= at) return null;
    this.db.prepare("UPDATE magic_links SET used_at = ? WHERE token_hash = ?").run(at, hash);
    return { email: row.email, name: row.name, look: row.look as Look };
  }

  /**
   * The account for a verified address: the existing one, or a new one named
   * after the link (numbered if the name got taken in the meantime).
   */
  userForEmail(email: string, name: string, look: Look): User {
    const existing = this.userByEmail(email);
    if (existing) return existing;
    const at = this.now();
    const id = randomBytes(9).toString("base64url");
    const finalName = this.freeName(name);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("INSERT INTO users (id, name, look, created_at, last_seen) VALUES (?, ?, ?, ?, ?)").run(id, finalName, look, at, at);
      this.db.prepare("INSERT INTO emails (email, user_id, verified_at) VALUES (?, ?, ?)").run(email, id, at);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { id, name: finalName, look };
  }

  createSession(userId: string): string {
    const token = newToken();
    const at = this.now();
    this.db
      .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used) VALUES (?, ?, ?, ?, ?)")
      .run(hashToken(token), userId, at, at + SESSION_TTL_MS, at);
    return token;
  }

  /** The user behind a session token, touching `last_used`; null when unknown or expired. */
  userBySession(token: string): User | null {
    if (!token) return null;
    const at = this.now();
    const hash = hashToken(token);
    const row = this.db
      .prepare("SELECT u.id, u.name, u.look, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
      .get(hash) as (UserRow & { expires_at: number }) | undefined;
    if (!row) return null;
    if (row.expires_at <= at) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
      return null;
    }
    this.db.prepare("UPDATE sessions SET last_used = ? WHERE token_hash = ?").run(at, hash);
    this.db.prepare("UPDATE users SET last_seen = ? WHERE id = ?").run(at, row.id);
    return toUser(row);
  }

  deleteSession(token: string): boolean {
    const r = this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    return r.changes > 0;
  }

  setLook(userId: string, look: Look): void {
    this.db.prepare("UPDATE users SET look = ?, last_seen = ? WHERE id = ?").run(look, this.now(), userId);
  }

  /** `name`, or `name 2`, `name 3`… — the room's own rule, against the accounts table. */
  private freeName(base: string): string {
    if (!this.nameOwned(base)) return base;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const candidate = `${base.slice(0, LIMITS.nameMax - suffix.length).trimEnd()}${suffix}`;
      if (!this.nameOwned(candidate)) return candidate;
    }
  }
}

function toUser(row: UserRow): User {
  return { id: row.id, name: row.name, look: row.look as Look };
}
