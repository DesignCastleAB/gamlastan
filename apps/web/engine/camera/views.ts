/**
 * Named camera poses over Gamla Stan, for the map camera (`?view=`) and the
 * capture scripts. Space is metres: +x east, -z north, the origin on
 * Stortorget, the quays at 2.2 m.
 */
export type EngineView = "home" | "close" | "figures" | "harbour";

export interface Pose {
  position: [number, number, number];
  target: [number, number, number];
}

/**
 * `home` looks in from the south-west over Riddarfjärden; `close` is over the
 * roofs round Stortorget; `figures` stands at eye height in the square;
 * `harbour` is Skeppsbron from the water.
 */
export const VIEWS: Record<EngineView, Pose> = {
  home: { position: [-420, 330, 430], target: [10, 2, -60] },
  close: { position: [40, 60, 95], target: [5, 8, -45] },
  figures: { position: [-2, 4, 14], target: [2, 8, -30] },
  harbour: { position: [480, 45, 80], target: [290, 4, -50] },
};
