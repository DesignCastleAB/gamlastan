import * as THREE from "three";
import { Effect } from "postprocessing";

/**
 * The colour grade: the last thing done to the picture, after tone mapping,
 * on the colours as the screen will show them.
 *
 * A look for each hour and weather — a clear noon a little warm and full, the
 * golden hour amber in the lights over cool shadows, the blue hour and the
 * night blue in the darks with the lamps kept warm, rain and overcast drained
 * and flat, snow cold and bright — as the photographer's few dials: colour
 * offset in the shadows (lift), gain in the lights, contrast about the middle,
 * saturation. They are blended by how much of each hour it is (`set`), so the
 * look drifts with the sun. With a soft vignette, and a grain of dither that
 * keeps the night sky from banding.
 */
export interface Look {
  lift: [number, number, number];
  gain: [number, number, number];
  contrast: number;
  saturation: number;
  vignette: number;
}

export const LOOKS = {
  noon: { lift: [0.0, 0.002, 0.008], gain: [1.015, 1.0, 0.975], contrast: 1.07, saturation: 1.08, vignette: 0.16 },
  golden: { lift: [0.0, 0.006, 0.026], gain: [1.06, 0.995, 0.9], contrast: 1.08, saturation: 1.12, vignette: 0.22 },
  night: { lift: [0.0, 0.006, 0.02], gain: [1.02, 1.0, 0.985], contrast: 1.06, saturation: 1.06, vignette: 0.3 },
  overcast: { lift: [0.006, 0.01, 0.016], gain: [0.985, 1.0, 1.01], contrast: 1.02, saturation: 0.9, vignette: 0.18 },
  snow: { lift: [0.004, 0.008, 0.018], gain: [0.985, 1.0, 1.02], contrast: 1.04, saturation: 0.94, vignette: 0.16 },
} satisfies Record<string, Look>;

/** The look for this hour and weather: shares of each, all 0..1. */
export function lookFor(s: { golden: number; night: number; overcast: number; snow: number }): Look {
  const out: Look = structuredClone(LOOKS.noon) as Look;
  const to = (l: Look, k: number) => {
    for (let i = 0; i < 3; i++) {
      out.lift[i]! += (l.lift[i]! - out.lift[i]!) * k;
      out.gain[i]! += (l.gain[i]! - out.gain[i]!) * k;
    }
    for (const f of ["contrast", "saturation", "vignette"] as const) out[f] += (l[f] - out[f]) * k;
  };
  to(LOOKS.overcast as Look, s.overcast);
  to(LOOKS.golden as Look, s.golden * (1 - s.overcast * 0.8));
  to(LOOKS.snow as Look, s.snow * (1 - s.night));
  to(LOOKS.night as Look, s.night * (1 - s.snow * 0.3));
  return out;
}

export class GradeEffect extends Effect {
  constructor() {
    super(
      "Grade",
      /* glsl */ `
      uniform vec3 lift;
      uniform vec3 gain;
      uniform vec3 dials; // contrast, saturation, vignette
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = inputColor.rgb;
        // the gain on the lights, the lift in the darks: white stays under white
        c = c * mix(vec3(1.0), gain, smoothstep(0.1, 0.8, c)) + lift * (1.0 - c) * (1.0 - c);
        // contrast about a middle grey, eased at both ends so nothing clips
        vec3 s = c * c * (3.0 - 2.0 * c);
        c = mix(c, s, (dials.x - 1.0) * 3.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, dials.y);
        vec2 q = (uv - 0.5) * vec2(1.0, 0.85);
        c *= 1.0 - dials.z * smoothstep(0.12, 0.62, dot(q, q) * 1.9);
        c += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
        outputColor = vec4(clamp(c, 0.0, 1.0), inputColor.a);
      }`,
      {
        uniforms: new Map<string, THREE.Uniform>([
          ["lift", new THREE.Uniform(new THREE.Vector3())],
          ["gain", new THREE.Uniform(new THREE.Vector3(1, 1, 1))],
          ["dials", new THREE.Uniform(new THREE.Vector3(1, 1, 0))],
        ]),
      },
    );
    // graded as seen: on display values, not on light
    this.inputColorSpace = THREE.SRGBColorSpace;
    this.outputColorSpace = THREE.SRGBColorSpace;
  }

  set(l: Look) {
    (this.uniforms.get("lift")!.value as THREE.Vector3).set(...l.lift);
    (this.uniforms.get("gain")!.value as THREE.Vector3).set(...l.gain);
    (this.uniforms.get("dials")!.value as THREE.Vector3).set(l.contrast, l.saturation, l.vignette);
  }
}
