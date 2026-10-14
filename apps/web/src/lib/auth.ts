import type { Look } from "@gamlastan/protocol";
import { presenceUrl } from "./presence";

/**
 * The account routes of the presence server (apps/server/src/auth), reached
 * over http(s) on the same host and port the socket uses. The session token
 * lives in localStorage under `gamlastan.session`; nothing here throws — a
 * server that cannot be reached comes back as `{ ok: false, error: "network" }`.
 */
export const SESSION_KEY = "gamlastan.session";

export interface AuthUser {
  id: string;
  name: string;
  look: Look;
}

export type AuthFail = { ok: false; error: string };

/** The presence URL's http(s) counterpart: ws://host:4100 -> http://host:4100. */
export function authUrl(): string {
  return presenceUrl().replace(/^ws/, "http").replace(/\/+$/, "");
}

export function readToken(): string | null {
  try {
    return window.localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function writeToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(SESSION_KEY, token);
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* private mode, blocked storage: the session lasts as long as the page */
  }
}

interface CallOptions {
  method?: "GET" | "POST";
  token?: string | null;
  body?: unknown;
}

/** One request; the JSON reply, or `{ ok: false, error }` from the server's `error` field or the network. */
async function call<T extends object>(path: string, o: CallOptions = {}): Promise<({ ok: true } & T) | AuthFail> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers["content-type"] = "application/json";
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  try {
    const res = await fetch(`${authUrl()}${path}`, {
      method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
      headers,
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: typeof data.error === "string" ? data.error : `http-${res.status}` };
    return { ok: true, ...(data as T) };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Ask for a magic link; in development the server may hand the link back as `devLink`. */
export function requestMagic(email: string, name: string, look: Look) {
  return call<{ devLink?: string }>("/auth/magic", { body: { email, name, look } });
}

/** Turn the link's token into a session. */
export function verifyMagic(token: string) {
  return call<{ token: string; user: AuthUser }>("/auth/verify", { body: { token } });
}

/** Who a session belongs to; `unauthorized` when it is stale. */
export function fetchMe(token: string) {
  return call<{ user: AuthUser }>("/auth/me", { token });
}

export function signOutSession(token: string) {
  return call<Record<string, never>>("/auth/signout", { method: "POST", token, body: {} });
}

export function saveLook(token: string, look: Look) {
  return call<{ user: AuthUser }>("/auth/profile", { token, body: { look } });
}
