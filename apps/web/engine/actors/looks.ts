/**
 * The looks a player can walk the city as: one glTF each in `public/engine/`,
 * every one with `idle`, `walk`, `run` and `jump` clips on a Mixamo-named
 * skeleton (actors/walker.ts says what a figure must have). The street crowd
 * (actors/city-people.ts) is drawn from the same files.
 */
export const LOOKS = {
  remy: "/engine/remy.glb",
  eve: "/engine/eve.glb",
  ch02: "/engine/ch02.glb",
  ch04: "/engine/ch04.glb",
  ch09: "/engine/ch09.glb",
  walker: "/engine/walker.glb",
} as const;

export type Look = keyof typeof LOOKS;

export const LOOK_NAMES = Object.keys(LOOKS) as Look[];

export const DEFAULT_LOOK: Look = "walker";

/** The file for a look, or the default's for a name that is not one. */
export function lookUrl(look: string | undefined): string {
  return (LOOKS as Record<string, string>)[look ?? ""] ?? LOOKS[DEFAULT_LOOK];
}
