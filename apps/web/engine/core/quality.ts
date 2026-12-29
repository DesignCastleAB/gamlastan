/**
 * Quality presets.
 *
 * Every expensive feature has a field here, so its cost can be measured with the
 * probe by switching it off: `?q=low|med|high` picks a preset, and
 * `?qset=shadowMapSize:1024,shadows:false` overrides single fields.
 * SSR and TAA from the plan's table are not here: `postprocessing` has neither,
 * so SMAA antialiases and the water reflects on its own (render/pipeline.ts).
 */
export interface Quality {
  name: "low" | "med" | "high";
  /** device-pixel-ratio ceiling */
  dpr: number;
  /** MSAA; only used without the post chain (SMAA does it with) */
  antialias: boolean;
  shadows: boolean;
  /** 1 = a single shadow map over the city; 2+ = cascaded (render/shadows.ts) */
  cascades: number;
  shadowMapSize: number;
  /** how far the cascades reach, metres */
  shadowFar: number;
  /** square side, in texels, of the prefiltered sky environment */
  envSize: number;
  /** the post chain at all (render/pipeline.ts) */
  post: boolean;
  ao: boolean;
  aoHalfRes: boolean;
  aoQuality: "Performance" | "Low" | "Medium" | "High" | "Ultra";
  bloomLevels: number;
  /** cloud layer ray steps (render/clouds.ts); 0 = none */
  cloudSteps: number;
  /** rain streaks and wet surfaces */
  rain: boolean;
  /** how far the street's benches, signs, railings and parked cars are drawn, metres, for a middling one (city/street-furniture.ts); 0 = none */
  furniture: number;
  /** planar reflection in the water, as a share of the screen's resolution (render/mirror.ts); 0 = the sky's map alone */
  waterMirror: number;
  /** the same in the wet street, when it rains */
  streetMirror: number;
  /** ray steps through the lit air: sun shafts, lamp halos, headlight beams (render/volumetric.ts); 0 = none */
  volumetric: number;
  /** the colour grade by the hour and the weather (render/grade.ts) */
  grade: boolean;
  /** Gerstner waves summed in the water (render/water.ts) */
  waves: number;
}

/** The presets, as numbers. */
const PRESETS: Record<Quality["name"], Quality> = {
  low: {
    name: "low", dpr: 1, antialias: true, shadows: true, cascades: 1, shadowMapSize: 2048, shadowFar: 900, envSize: 64,
    post: false, ao: false, aoHalfRes: true, aoQuality: "Performance", bloomLevels: 5, cloudSteps: 10, rain: false, waves: 2,
    furniture: 90, waterMirror: 0, streetMirror: 0, volumetric: 0, grade: false,
  },
  med: {
    name: "med", dpr: 1.25, antialias: false, shadows: true, cascades: 3, shadowMapSize: 2048, shadowFar: 1100, envSize: 128,
    post: true, ao: true, aoHalfRes: true, aoQuality: "Low", bloomLevels: 6, cloudSteps: 16, rain: true, waves: 3,
    furniture: 130, waterMirror: 0.35, streetMirror: 0.4, volumetric: 12, grade: true,
  },
  high: {
    name: "high", dpr: 1.5, antialias: false, shadows: true, cascades: 4, shadowMapSize: 2048, shadowFar: 1400, envSize: 256,
    post: true, ao: true, aoHalfRes: true, aoQuality: "Medium", bloomLevels: 6, cloudSteps: 22, rain: true, waves: 4,
    furniture: 170, waterMirror: 0.5, streetMirror: 0.5, volumetric: 20, grade: true,
  },
};

export function readQuality(search: string): Quality {
  const q = new URLSearchParams(search);
  const asked = q.get("q");
  const name = asked === "low" || asked === "med" || asked === "high" ? asked : asked === "medium" ? "med" : "high";
  const out: Quality = { ...PRESETS[name] };
  const set = q.get("qset");
  if (set) {
    const fields = out as unknown as Record<string, unknown>;
    for (const kv of set.split(",")) {
      const [k, v] = kv.split(":");
      if (!k || v === undefined || !(k in out)) continue;
      fields[k] = v === "true" ? true : v === "false" ? false : Number.isNaN(Number(v)) ? v : Number(v);
    }
  }
  return out;
}
