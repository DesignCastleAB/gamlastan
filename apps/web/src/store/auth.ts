import { create } from "zustand";
import type { Look } from "@gamlastan/protocol";
import { fetchMe, readToken, requestMagic, signOutSession, verifyMagic, writeToken, type AuthUser } from "@/lib/auth";

/**
 * Whether the player has an account, and the little state of getting one:
 * the address a link went to, the dev link the server may hand back, and
 * the last error. The session token itself stays in localStorage (lib/auth.ts)
 * and is mirrored here for the presence client's `join`.
 */
export type AuthStatus =
  /** no session, or one the server no longer knows */
  | "guest"
  /** a stored token is being asked about */
  | "checking"
  | "signed-in";

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  token: string | null;
  /** a link was sent here, and the landing page says so */
  pendingEmail: string | null;
  /** the link itself, when the server runs with the log transport */
  devLink: string | null;
  /** the server's `error` word, or `network`; cleared by the next attempt */
  error: string | null;
  sending: boolean;
  /** Ask the server about the stored token; `guest` when there is none or it is stale. */
  check(): Promise<void>;
  /** Ask for a magic link to this address, for this name and look. */
  signIn(email: string, name: string, look: Look): Promise<boolean>;
  /** Trade the link's token for a session. */
  verify(token: string): Promise<boolean>;
  signOut(): Promise<void>;
  /** Forget the pending mail and any error (the player changed their mind). */
  dismiss(): void;
}

export const useAuth = create<AuthState>((set, get) => ({
  status: "guest",
  user: null,
  token: null,
  pendingEmail: null,
  devLink: null,
  error: null,
  sending: false,

  async check() {
    const token = readToken();
    if (!token) {
      set({ status: "guest", user: null, token: null });
      return;
    }
    set({ status: "checking", token });
    const r = await fetchMe(token);
    if (r.ok) set({ status: "signed-in", user: r.user, token });
    else if (r.error === "network") set({ status: "guest", user: null, token });
    else {
      // the server does not know this token any more
      writeToken(null);
      set({ status: "guest", user: null, token: null });
    }
  },

  async signIn(email, name, look) {
    set({ sending: true, error: null, devLink: null });
    const r = await requestMagic(email, name, look);
    if (!r.ok) {
      set({ sending: false, error: r.error });
      return false;
    }
    set({ sending: false, pendingEmail: email, devLink: r.devLink ?? null });
    return true;
  },

  async verify(token) {
    set({ status: "checking", error: null });
    const r = await verifyMagic(token);
    if (!r.ok) {
      set({ status: get().user ? "signed-in" : "guest", error: r.error });
      return false;
    }
    writeToken(r.token);
    set({ status: "signed-in", user: r.user, token: r.token, pendingEmail: null, devLink: null });
    return true;
  },

  async signOut() {
    const token = get().token;
    writeToken(null);
    set({ status: "guest", user: null, token: null, pendingEmail: null, devLink: null, error: null });
    if (token) await signOutSession(token);
  },

  dismiss() {
    set({ pendingEmail: null, devLink: null, error: null });
  },
}));
