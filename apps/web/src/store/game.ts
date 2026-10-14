import { create } from "zustand";
import { DEFAULT_LOOK, LOOK_NAMES, type Look } from "@engine/actors/looks";

/**
 * What React holds about the game: who the player is, which screen is up,
 * who else is in the square and what has been said. The engine reads the
 * player's name and look once at mount (components/EngineWorld.tsx); the
 * presence client (lib/presence.ts) writes the rest a few times a second at
 * most, never per frame.
 */
export type Phase = "landing" | "playing";

/** The socket to the presence server, as the HUD shows it. */
export type Connection = "offline" | "connecting" | "online" | "full" | "error";

export interface Player {
  id: string;
  name: string;
  look: Look;
}

export interface ChatMessage {
  /** the server's message id, or a local one for the player's own line before it echoes */
  id: string;
  playerId: string;
  name: string;
  text: string;
  /** ms since the epoch, server time */
  at: number;
  /** said by this player */
  mine: boolean;
}

/** How many chat lines the panel keeps. */
export const CHAT_KEEP = 200;

export interface GameState {
  /** the name over the player's head */
  name: string;
  /** which figure they walk as (engine/actors/looks.ts) */
  look: Look;
  phase: Phase;
  setName(name: string): void;
  setLook(look: Look): void;
  setPhase(phase: Phase): void;

  connection: Connection;
  /** this player's id in the room, once the server has answered the join */
  selfId: string | null;
  /** everyone in the room, this player included */
  players: Player[];
  messages: ChatMessage[];
  setConnection(connection: Connection, selfId?: string | null): void;
  setPlayers(players: Player[]): void;
  addMessage(message: ChatMessage): void;
  /**
   * Say something to the room. The presence client installs the real sender
   * with `setSender` once connected; before that a line is kept locally so
   * the panel still works offline.
   */
  sendChat(text: string): void;
  setSender(send: ((text: string) => void) | null): void;
  /** installed by the presence client; HUD code calls `sendChat` instead */
  _send?: (text: string) => void;
  /** the chat input has the keyboard: the walker must ignore WASD while this is true */
  typing: boolean;
  setTyping(typing: boolean): void;
}

let localSeq = 0;

export const useGame = create<GameState>((set, get) => ({
  name: "walker",
  look: DEFAULT_LOOK,
  phase: "landing",
  setName: (name) => set({ name: name.trim().replace(/\s+/g, " ").slice(0, 20) || "walker" }),
  setLook: (look) => set({ look: LOOK_NAMES.includes(look) ? look : DEFAULT_LOOK }),
  setPhase: (phase) => set({ phase }),

  connection: "offline",
  selfId: null,
  players: [],
  messages: [],
  setConnection: (connection, selfId) => set(selfId === undefined ? { connection } : { connection, selfId }),
  setPlayers: (players) => set({ players }),
  addMessage: (message) =>
    set((s) => {
      const messages = s.messages.length >= CHAT_KEEP ? s.messages.slice(s.messages.length - CHAT_KEEP + 1) : s.messages.slice();
      messages.push(message);
      return { messages };
    }),
  sendChat: (text) => {
    const clean = text.trim().slice(0, 200);
    if (!clean) return;
    const sender = get()._send;
    if (sender) sender(clean);
    else get().addMessage({ id: `local-${++localSeq}`, playerId: "self", name: get().name, text: clean, at: Date.now(), mine: true });
  },
  setSender: (send) => set({ _send: send ?? undefined }),
  typing: false,
  setTyping: (typing) => set({ typing }),
}));
