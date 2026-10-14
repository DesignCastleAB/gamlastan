import { create } from "zustand";
import { DEFAULT_LOOK, LOOK_NAMES, type Look } from "@engine/actors/looks";

/**
 * Who the player is and where they are in the game: the one piece of state
 * React holds. The engine reads it once at mount (components/EngineWorld.tsx);
 * nothing in here changes per frame.
 */
export type Phase = "landing" | "playing";

export interface GameState {
  /** the name over the player's head */
  name: string;
  /** which figure they walk as (engine/actors/looks.ts) */
  look: Look;
  phase: Phase;
  setName(name: string): void;
  setLook(look: Look): void;
  setPhase(phase: Phase): void;
}

export const useGame = create<GameState>((set) => ({
  name: "walker",
  look: DEFAULT_LOOK,
  phase: "playing",
  setName: (name) => set({ name: name.trim().slice(0, 24) || "walker" }),
  setLook: (look) => set({ look: LOOK_NAMES.includes(look) ? look : DEFAULT_LOOK }),
  setPhase: (phase) => set({ phase }),
}));
