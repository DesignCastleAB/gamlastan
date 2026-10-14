import type { CityData } from "./osm-city";
import { setTerrain } from "./terrain";

/**
 * The height a person's feet stand at in the real city: what the people
 * (actors/city-people.ts) ask. It is the town's one ground (city/terrain.ts
 * `groundAt`: the hill, and a bridge's deck where there is one) with the
 * paving's few centimetres on top, as osm-city.ts lays it.
 */
const PAVING = 0.07;

export type HeightAt = (x: number, z: number) => number;

export function walkHeight(data: CityData): HeightAt {
  const ground = setTerrain(data);
  return (x, z) => ground.at(x, z) + PAVING;
}
