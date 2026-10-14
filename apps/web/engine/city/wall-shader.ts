/**
 * A house's state, carried on its walls' `aCond` attribute (city/osm-city.ts
 * `setCondition`) and read here as `vCond`: x its surface — 0 the city's own
 * render, 1 freshly restored, 2 under works, 3 stripped to the brick, 4 derelict
 * — with, on a restored house, how fresh the paint is as the fraction
 * (`PAINT`); y its lights (0 the city's own, 1 lived in, 2 dark, 3 the ground
 * floor boarded, 4 every opening boarded). `HIGHLIGHT` added to x lifts the
 * house: for whatever is under the pointer, or being pointed out.
 */
export const SURFACE = { city: 0, restored: 1, works: 2, stripped: 3, ruin: 4 } as const;
export const HIGHLIGHT = 10;
export const PAINT = 0.45;
export const LIGHTS = { city: 0, lived: 1, dark: 2, boardedGround: 3, boardedAll: 4 } as const;

/**
 * The state's half of the wall's fragment work (city/materials.ts runs it
 * before the window grid, so the windows draw over it). It leaves two numbers
 * at `main`'s scope for the grid: `condSurface` (the surface, the highlight
 * taken off) and `condFresh` (0..1, a restored house's fresh paint — the glass
 * is clean while it is fresh).
 */
export const STATE_FRAGMENT = /* glsl */ `
// a house under the pointer carries HIGHLIGHT on top of its surface
float condHi = step(${HIGHLIGHT - 0.5}, vCond.x);
float condSurface = floor(vCond.x - condHi * ${HIGHLIGHT.toFixed(1)} + 0.5);
float condFresh = condSurface > 0.5 && condSurface < 1.5 ? clamp((vCond.x - condHi * ${HIGHLIGHT.toFixed(1)} - condSurface) / ${PAINT.toFixed(2)}, 0.0, 1.0) : 0.0;
{
  float hi = condHi;
  float surf = condSurface;
  if (surf > 0.5) {
    vec2 q = vCityUv;
    float n = condNoise(q * vec2(0.32, 0.45) + mod(vWall.z, 97.0)) * 0.65 + condNoise(q * 1.4 + mod(vWall.z, 97.0) * 3.0) * 0.35;
    if (surf < 1.5) {
      // restored: fresh lime-wash in the house's own tint, brighter, the weathering painted out; a new
      // coat is cleaner, a touch brighter and with a soft sheen, and weathers back
      float f = condFresh;
      vec3 wash = vColor.rgb * mix(0.8, 0.9, f) * (0.94 + 0.08 * n);
      diffuseColor.rgb = mix(diffuseColor.rgb, wash, mix(0.45, 0.82, f));
      roughnessFactor = mix(mix(roughnessFactor, 0.85, 0.5), 0.5, f);
    } else if (surf < 3.5) {
      // under works: the render hacked off in patches down to the brick; more of it on a stripped house
      float cut = surf < 2.5 ? 0.7 : 0.5;
      float bare = smoothstep(cut, cut + 0.025, n) * step(0.6, q.y);
      // brick courses, 8 cm, half-lapped; the joints fade out before they would shimmer
      float row = floor(q.y / 0.08);
      float jf = fwidth(q.y / 0.08);
      float col = q.x / 0.25 + 0.5 * mod(row, 2.0);
      vec2 bq = vec2(fract(col), fract(q.y / 0.08));
      float joint = max(step(0.88, bq.x), step(0.78, bq.y)) * (1.0 - smoothstep(0.25, 0.6, jf));
      vec3 brick = vec3(0.42, 0.2, 0.14) * (0.78 + 0.4 * cityHash(row * 13.0 + floor(col)));
      brick = mix(brick, vec3(0.55, 0.53, 0.48), joint);
      // a pale, broken rim of render round each patch
      float rim = smoothstep(cut - 0.035, cut, n) * (1.0 - bare) * step(0.6, q.y);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.7 + vec3(0.16, 0.15, 0.13), rim * 0.7);
      diffuseColor.rgb = mix(diffuseColor.rgb, brick, bare);
      roughnessFactor = mix(roughnessFactor, 1.0, bare);
    } else {
      // derelict: soot and damp, streaked down the wall, green with damp at its foot
      float streak = condNoise(vec2(q.x * 2.5, q.y * 0.12) + mod(vWall.z, 97.0));
      float grey = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(grey) * vec3(0.95, 0.92, 0.86), 0.7);
      diffuseColor.rgb *= (0.32 + 0.22 * n) * (0.7 + 0.3 * streak);
      float damp = 1.0 - smoothstep(0.2, 1.1 + 0.9 * n, q.y);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.085, 0.045), damp * 0.6);
      roughnessFactor = mix(roughnessFactor, 1.0, 0.6);
    }
  }
  // highlighted: the walls lifted and warmed a little, enough to tell the house from its neighbours
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.45 + vec3(0.1, 0.08, 0.045), hi);
}
`;

/**
 * The walls' fragment work (city/materials.ts hooks it into the plaster and
 * brick materials): the window grid, cut into the wall rather than painted on
 * it, the rooms behind the glass, and the weather on the render.
 *
 * Everything is in the wall's own frame, in metres: `vCityUv` is (along the
 * façade, up from the ground), and the wall's tangent — which way "along"
 * runs in the world — is recovered from the screen-space derivatives, since
 * the builder winds some rings one way and some the other. With the normal and
 * the up axis that makes a tangent space, and the view ray and the sun can be
 * turned into it:
 *
 * - **Depth.** The glass stands 18 cm back (a door 22 cm). The view ray is
 *   followed into the opening: it meets the glass, or one of the four reveals
 *   first, and whatever it meets is what the pixel shows. The reveals carry
 *   their own normals (`cityReliefN`, swapped in after the normal map), so the
 *   sun and the lanterns light the jamb that faces them and leave the soffit
 *   dark; the sun's own ray is followed back out of the recess, so the head
 *   and the jambs throw their shadow on the glass. A stone sill under each
 *   window catches the light on its top and drips a shadow below.
 * - **Rooms.** Behind each window a room the width of its bay, a storey tall
 *   and four metres deep: one ray–box intersection finds the back wall, a side
 *   wall, the floor or the ceiling — papered, boarded, plastered — with a dark
 *   cupboard or sofa against the back wall and a picture over it, and curtains
 *   half drawn at some windows, café nets at others. By day the room is dim
 *   and the glass (smooth, so the environment map's sky lies on it with the
 *   Fresnel falloff) reflects; by night a lit room glows round a ceiling lamp
 *   and the frame and the bars stand dark against it.
 * - **Weather.** Rain streaks from every sill and from the cornice, a band of
 *   grime and splash at the foot of the wall, damp and moss low on the walls
 *   near the quays, patches of newer render, south fronts faded by the sun,
 *   and a little occlusion under the cornice, at the foot and round every
 *   opening. A restored house (SURFACE above) keeps a trace of it; a derelict one
 *   has its own.
 *
 * All of it fades to the flat window as a pixel covers more than a few
 * centimetres of wall: far off the recess would only shimmer. Hashes are
 * arithmetic (no `sin`), on small inputs — Metal's `sin` loses its way on
 * large arguments.
 */

/** The quay's ground, metres (osm-city.ts `GROUND`): damp climbs the walls standing lowest. */
const QUAY = 2.2;

/** Declarations, after `#include <common>` and the window grid's own (materials.ts `WINDOWS`). */
export const WALL_PARS = /* glsl */ `
varying vec3 vWallPos;
varying vec3 vWallN;
// the relief's normal (world) and how much of the surface's it replaces, applied after the normal map
vec3 cityReliefN = vec3(0.0, 1.0, 0.0);
float cityRelief = 0.0;
float wallHash(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float wallHash2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float wallNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wallHash2(i), wallHash2(i + vec2(1.0, 0.0)), f.x), mix(wallHash2(i + vec2(0.0, 1.0)), wallHash2(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

/** The vertex side: the world position and normal the tangent frame is built from. */
export const WALL_VERTEX = /* glsl */ `
vWallPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWallN = normalize(mat3(modelMatrix) * objectNormal);
`;

/** After `normal_fragment_maps`: the reveals', the glass's and the sills' own normals. */
export const WALL_NORMAL = /* glsl */ `
if (cityRelief > 0.001) normal = normalize(mix(normal, normalize((viewMatrix * vec4(cityReliefN, 0.0)).xyz), cityRelief));
`;

/**
 * The window grid, on a wall whose uv is (metres along the façade, metres up
 * from the ground). Every house draws its own: bay width, window size and
 * proportion, the colour of its joinery and its storey height (vWall.x, from
 * the mapped floor count) come from its seed. Above a 4 m ground floor with a
 * door every third bay, a piano nobile may stand taller, and under the eaves
 * the top floor may be a low attic with small square lights. Nothing above
 * the wall's top (vWall.y) — that is the cornice's and the roof's.
 */
export const WALL_FRAGMENT = /* glsl */ `
{
  float seed = vWall.z;
  float sd = mod(seed, 211.0);
  float bay = 2.4 + cityHash(seed) * 0.4;
  float along = vCityUv.x;
  float up = vCityUv.y;
  float top = vWall.y;
  float bi = floor(along / bay);
  float bx = fract(along / bay) - 0.5;
  float ground = 4.0;
  float storey = vWall.x > 0.5 ? vWall.x : 3.2;
  float inStorey = up < ground ? up : mod(up - ground, storey);
  float level = up < ground ? 0.0 : floor((up - ground) / storey) + 1.0;
  float levels = max(1.0, floor((top - ground) / storey + 0.25));
  float aa = 0.02;
  // not in the plinth, not under the cornice, not on a wall too short for a window
  float wallZone = step(0.6, up) * step(up, top - 0.7) * step(4.0, top);
  // this house's windows: a width, a height, and whether it has a piano nobile and an attic
  float hw = 0.46 + cityHash(seed * 3.1) * 0.16;
  float hh = min(0.78 + cityHash(seed * 5.7) * 0.2, storey * 0.31);
  bool nobile = level > 0.5 && level < 1.5 && cityHash(seed * 9.3) > 0.45;
  bool attic = level > 0.5 && level >= levels && levels >= 2.0 && cityHash(seed * 11.9) > 0.4;
  bool door = level < 0.5 && mod(bi + floor(seed * 7.0), 3.0) < 0.5;
  vec2 hs = door ? vec2(0.62, 1.35) : level < 0.5 ? vec2(hw + 0.08, 1.15) : vec2(hw, hh);
  if (nobile) hs.y = min(hs.y * 1.18, storey * 0.36);
  if (attic) hs = vec2(hw * 0.8, min(hw * 0.8, storey * 0.22));
  float sillH = level < 0.5 ? 0.7 : (storey - 2.0 * hs.y) * 0.42;
  float cy = door ? 1.35 : sillH + hs.y;
  vec2 p = vec2(bx * bay, inStorey - cy);
  float w = box2(p, hs, aa) * wallZone;
  float noDoor = door ? 0.0 : 1.0;
  float sill = box2(p - vec2(0.0, -hs.y - 0.05), vec2(hs.x + 0.1, 0.05), aa) * wallZone * noDoor;
  float surround = box2(p, hs + 0.13, aa) * wallZone - w;
  // joinery in the town's colours — linseed off-white, grey-green, umber — never a bright white
  float jc = cityHash(seed * 13.7);
  vec3 joinery = jc < 0.5 ? vec3(0.6, 0.58, 0.52) : jc < 0.8 ? vec3(0.36, 0.42, 0.37) : vec3(0.26, 0.19, 0.13);
  vec3 wood = door ? vec3(0.23, 0.15, 0.09) : joinery;
  vec3 stone = vec3(0.68, 0.65, 0.58);
  float lights = floor(vCond.y + 0.5);
  bool boarded = (lights > 2.5 && level < 0.5) || lights > 3.5;

  // ---- the wall's frame in the world: normal, the tangent "along" runs on, up
  float hl = length(vWallN.xz);
  vec3 N = hl > 0.01 ? vec3(vWallN.x / hl, 0.0, vWallN.z / hl) : vec3(0.0, 0.0, 1.0);
  vec3 T = vec3(N.z, 0.0, -N.x);
  float handed = dot(dFdx(vWallPos), T) * dFdx(along) + dot(dFdy(vWallPos), T) * dFdy(along);
  if (handed < 0.0) T = -T;
  vec3 Vw = normalize(vWallPos - cameraPosition);
  vec3 V = vec3(dot(Vw, T), Vw.y, dot(Vw, N));
  #if NUM_DIR_LIGHTS > 0
    vec3 Lw = normalize((vec4(directionalLights[0].direction, 0.0) * viewMatrix).xyz);
  #else
    vec3 Lw = vec3(0.0, 1.0, 0.0);
  #endif
  vec3 L = vec3(dot(Lw, T), Lw.y, dot(Lw, N));
  // how much wall a pixel covers: the relief and the fine weather fade out before they would shimmer
  float footprint = fwidth(along) + fwidth(up);
  float near = 1.0 - smoothstep(0.025, 0.07, footprint);
  // a face of the wall proper, not a moulding or a gable end (their metres are all zero)
  float face = step(1e-5, fwidth(up)) * step(0.5, hl);
  // the sun above the horizon, and in front of this wall
  float sunUp = smoothstep(0.0, 0.12, Lw.y) * (1.0 - uNight);

  // ---- weather on the render
  {
    float hi = step(${HIGHLIGHT - 0.5}, vCond.x);
    float surf = floor(vCond.x - hi * ${HIGHLIGHT.toFixed(1)} + 0.5);
    // a restored house has had it painted out; a derelict one is soot and damp already
    float weather = face * (surf > 0.5 && surf < 1.5 ? 0.3 : surf > 3.5 ? 0.0 : 1.0);
    vec3 wc = diffuseColor.rgb;
    // patches of newer render, a shade fresher, over a slow unevenness of the old
    float patchN = wallNoise(vCityUv * vec2(0.16, 0.22) + sd * 1.37);
    wc *= mix(0.92 + 0.1 * patchN, 1.08, smoothstep(0.6, 0.64, patchN));
    // a south front (+z) bleached by the sun: paler, less saturated
    float south = max(0.0, N.z);
    float lum = dot(wc, vec3(0.3, 0.55, 0.15));
    wc = mix(wc, vec3(lum) * vec3(1.03, 1.0, 0.95) + 0.035, 0.22 * south);
    // rain streaks: from under each sill, down the wall below it, and from the cornice
    float colM = 1.0 - smoothstep(hs.x - 0.25, hs.x + 0.1, abs(p.x));
    float below = -(p.y + hs.y + 0.1);
    float fromSill = wallZone * colM * smoothstep(0.0, 0.05, below) * exp(-below * 0.9) * noDoor;
    float fromTop = top - 0.75 - up;
    float fromCornice = top > 0.5 ? step(0.0, fromTop) * exp(-max(fromTop, 0.0) * 0.55) : 0.0;
    float streak = max(fromSill, fromCornice);
    // (the noise only where there is a streak to cut: most of the wall has none)
    if (streak > 0.01) {
      // thin runs, a few centimetres wide, each its own length
      float runs = wallNoise(vec2(along * 11.0, up * 0.35) + sd * 3.1);
      float reach = wallNoise(vec2(along * 3.0, 7.0) + sd);
      streak *= smoothstep(0.45, 0.8, runs) * smoothstep(0.1, 0.6, reach);
      wc = mix(wc, wc * vec3(0.66, 0.64, 0.6), streak * 0.85 * (0.4 + 0.6 * near));
    }
    if (up < 1.6) {
      // the foot of the wall: street grime a hand or two high, and splash above it
      float footN = wallNoise(vec2(along * 1.1, up * 2.3) + sd);
      float grime = 1.0 - smoothstep(0.2, 0.75 + 0.45 * footN, up);
      float splash = smoothstep(0.66, 0.8, wallNoise(vCityUv * vec2(9.0, 7.0) + sd)) * (1.0 - smoothstep(0.4, 1.4, up)) * near;
      wc = mix(wc, wc * vec3(0.6, 0.58, 0.54), grime * 0.8 + splash * 0.4);
      // damp and moss low on the walls that stand lowest, by the water, in patches
      float low = 1.0 - smoothstep(${(QUAY + 0.25).toFixed(2)}, ${(QUAY + 1.5).toFixed(2)}, vWallPos.y);
      float moss = low * smoothstep(0.45, 0.72, wallNoise(vec2(along * 0.8, up * 1.7) + sd * 2.1));
      wc = mix(wc, wc * vec3(0.58, 0.66, 0.47), moss * 0.75);
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, wc, weather);
    // occlusion: under the cornice, at the foot, and round each opening's stone surround
    float ao = 1.0;
    if (top > 0.5) ao *= 0.78 + 0.22 * smoothstep(0.0, 1.1, top - up);
    ao *= 0.86 + 0.14 * smoothstep(0.0, 0.8, up);
    float ring = max(abs(p.x) - hs.x, abs(p.y) - hs.y) - 0.13;
    ao *= 1.0 - 0.14 * wallZone * step(0.0, ring) * (1.0 - smoothstep(0.0, 0.3, ring));
    diffuseColor.rgb *= mix(1.0, ao, face);
  }

  // ---- the stone surround, and the sill's drip shadow
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.85 + stone * 0.15, surround * 0.55);
  float drip = box2(p - vec2(0.0, -hs.y - 0.16), vec2(hs.x + 0.06, 0.06), 0.04) * wallZone * noDoor;
  diffuseColor.rgb *= 1.0 - 0.3 * drip * max(sunUp, 0.5);
  float glassHere = 0.0;
  vec3 glow = vec3(0.0);
  // (all of the opening's work only inside one: most of a wall is wall)
  if (w > 0.001) {
  // ---- into the opening: the glass stands back, the reveals round it
  float D = (door ? 0.22 : 0.18) * near * (boarded ? 0.0 : 1.0);
  vec3 Vr = vec3(V.xy, min(V.z, -0.08));
  vec3 iv = 1.0 / vec3(abs(Vr.x) > 1e-4 ? Vr.x : 1e-4, abs(Vr.y) > 1e-4 ? Vr.y : 1e-4, Vr.z);
  float tg = D / -Vr.z;
  float tjx = ((Vr.x >= 0.0 ? hs.x : -hs.x) - p.x) * iv.x;
  float tjy = ((Vr.y >= 0.0 ? hs.y : -hs.y) - p.y) * iv.y;
  float tside = max(0.0, min(tjx, tjy));
  bool onGlass = tg <= tside;
  float tHit = min(tg, tside);
  vec2 q = p + Vr.xy * tHit;
  float hitZ = Vr.z * tHit; // metres behind the wall's face, <= 0
  // the sun's ray back out of the recess: does it clear the head and the jambs?
  float sunShade = L.z > 0.02 ? 1.0 - box2(q + L.xy * (-hitZ / L.z), hs + 0.005, 0.015) : 0.0;
  sunShade *= sunUp * step(0.001, D);

  // ---- the glass plane: frame, bars, curtains, and the room behind
  float gIn = box2(q, hs - 0.065, aa);
  float t1 = attic ? 0.0 : hs.y * 0.33;
  float bars = (1.0 - step(0.03, abs(q.x))) + (1.0 - step(0.03, abs(q.y - t1))) + (1.0 - step(0.03, abs(q.y + t1)));
  bars = clamp(bars, 0.0, 1.0) * gIn * noDoor;
  float pane = gIn * (1.0 - bars) * noDoor;
  // this room: its paper, how bright it is, what stands in it
  float rs = wallHash(bi * 17.0 + level * 131.0 + sd * 7.31);
  float rs2 = fract(rs * 7.13 + 0.37);
  float rs3 = fract(rs * 13.7 + 0.61);
  vec3 paper = rs < 0.25 ? vec3(0.62, 0.56, 0.42) : rs < 0.5 ? vec3(0.46, 0.54, 0.47) : rs < 0.75 ? vec3(0.64, 0.5, 0.46) : vec3(0.52, 0.56, 0.6);
  paper *= 0.6 + 0.55 * rs2;
  float rx = bay * 0.5 - 0.05;
  float y0 = -cy;
  float y1 = (level < 0.5 ? ground : storey) - cy;
  float roomD = 4.0;
  vec3 ro = vec3(q, -D);
  float tx = ((Vr.x >= 0.0 ? rx : -rx) - ro.x) * iv.x;
  float ty = ((Vr.y >= 0.0 ? y1 : y0) - ro.y) * iv.y;
  float tz = (-D - roomD - ro.z) * iv.z;
  float tr = min(tx, min(ty, tz));
  vec3 h = ro + Vr * tr;
  vec3 room;
  if (tr == tz) {
    room = paper * (0.95 + 0.05 * cos(h.x * 40.0) * near);
    // a cupboard or a sofa against the back wall, and a picture over it
    float fx = (rs3 - 0.5) * rx;
    float fh = rs3 > 0.55 ? 1.9 : 0.85;
    float furn = step(abs(h.x - fx), 0.3 + 0.35 * rs2) * step(h.y, y0 + fh) * step(0.2, rs3);
    room = mix(room, vec3(0.13, 0.09, 0.07), furn);
    room = mix(room, vec3(0.22, 0.17, 0.1), box2(h.xy - vec2(-fx * 0.8, y0 + 1.65), vec2(0.24, 0.18), 0.01) * step(rs2, 0.6));
  } else if (tr == tx) {
    room = paper * 0.8;
  } else if (Vr.y < 0.0) {
    // boards, their joints across the room
    room = vec3(0.34, 0.22, 0.13) * (0.8 + 0.25 * wallHash(floor(h.x / 0.16) + sd));
  } else {
    room = vec3(0.82, 0.8, 0.75);
  }
  float deep = clamp((-h.z - D) / roomD, 0.0, 1.0);
  // curtains: drawn in from both sides at some windows, a café net over the lower half at others
  float cw = fract(rs * 3.71 + 0.19);
  float gx = hs.x - 0.065;
  float drawn = 0.18 + 0.32 * rs2;
  float curtain = cw < 0.45 && !attic ? step(gx * (1.0 - drawn), abs(q.x)) : 0.0;
  float net = cw >= 0.45 && cw < 0.65 ? step(q.y, -0.04) * 0.8 : 0.0;
  vec3 cloth = cw < 0.15 ? vec3(0.5, 0.18, 0.14) : cw < 0.32 ? vec3(0.74, 0.7, 0.6) : vec3(0.34, 0.38, 0.3);
  cloth *= 0.86 + 0.14 * cos(q.x * 38.0) * near;
  float veil = max(curtain, net);
  vec3 veilC = curtain > 0.5 ? cloth : vec3(0.84, 0.83, 0.79);
  // by day the room is dim behind the glass, and dimmer the further in; the glass's own sheen is the lighting's
  vec3 glassC = mix(room * mix(0.34, 0.1, deep), veilC * 0.5, veil);
  vec3 doorC = wood * (0.85 + 0.15 * box2(q - vec2(0.0, 0.3), vec2(0.4, 0.75), 0.03));
  vec3 atGlass = door ? mix(wood * 0.8, doorC, gIn) : mix(joinery, glassC, pane);
  // the reveals: lime-washed like the surround, darker deeper in
  vec3 revealC = mix(diffuseColor.rgb, stone, 0.15) * mix(0.9, 0.55, clamp(-hitZ / max(D, 1e-3), 0.0, 1.0));
  vec3 revealN = tjx < tjy ? (Vr.x >= 0.0 ? -T : T) : vec3(0.0, Vr.y >= 0.0 ? -1.0 : 1.0, 0.0);
  // with the sun behind the wall no jamb of it can see the sun either: lit as the wall is, by the sky
  if (L.z <= 0.02 && dot(revealN, Lw) > 0.0 && revealN.y < 0.5) revealN = normalize(revealN * 0.3 + N);
  vec3 openC = onGlass ? atGlass : revealC;
  // the recess's corners and the head's shadow
  float edge = min(hs.x - abs(q.x), hs.y - abs(q.y));
  openC *= onGlass ? 1.0 - 0.3 * step(0.001, D) * (1.0 - smoothstep(0.0, 0.12, edge)) : 1.0;
  openC *= 1.0 - 0.55 * sunShade;

  diffuseColor.rgb = mix(diffuseColor.rgb, openC, w);
  glassHere = onGlass ? pane : 0.0;
  roughnessFactor = mix(roughnessFactor, onGlass ? mix(0.55, 0.06, pane) : 0.9, w);
  // normals: the glass flat, a reveal its own way
  cityReliefN = onGlass ? N : revealN;
  cityRelief = w;
  // at night, about a third of the windows are lit, warm, the same ones every night; most of them in a
  // house that is lived in, none in one gone dark. A lit room glows round its ceiling lamp; a drawn
  // curtain glows through; now and then a room is lit cooler, by a screen
  vec3 lamp = vec3(0.0, y1 - 0.45, -D - roomD * 0.4);
  vec3 dl = h - lamp;
  float lampF = 1.0 / (1.0 + dot(dl, dl) * 0.35);
  vec3 warm = rs3 > 0.92 ? vec3(0.62, 0.72, 1.0) : vec3(1.0, 0.72, 0.42);
  // bright enough to read as a lit window from across a square, warm enough to never go white
  glow = mix(room * warm * (0.6 + 3.2 * lampF), veilC * vec3(1.0, 0.72, 0.42) * 1.5, veil);
  }
  // the sill: stone, its top turned up to the sky and its nose down
  diffuseColor.rgb = mix(diffuseColor.rgb, stone * 0.88, sill);
  if (sill > 0.001) {
    float upper = smoothstep(-hs.y - 0.08, -hs.y - 0.03, p.y);
    cityReliefN = normalize(N + vec3(0.0, mix(-0.7, 1.4, upper), 0.0));
    cityRelief = sill * near;
  }

  // the house's lights (vCond.y, LIGHTS above): 1 lived in, 2 dark, 3 the ground floor boarded,
  // 4 every opening boarded; planks nailed across the opening, frame and all
  if (boarded) {
    float plank = fract(p.y * 4.5 + (door ? 0.0 : 0.5));
    vec3 board = vec3(0.12, 0.08, 0.05) * (0.75 + 0.4 * cityHash(floor(p.y * 4.5) + bi * 7.0 + sd));
    board *= mix(0.45, 1.0, smoothstep(0.0, 0.08, plank) * (1.0 - smoothstep(0.92, 1.0, plank)));
    diffuseColor.rgb = mix(diffuseColor.rgb, board, w);
    roughnessFactor = mix(roughnessFactor, 0.9, w);
    glassHere = 0.0;
  }
  float litAt = lights < 0.5 ? 0.62 : lights < 1.5 ? 0.3 : 2.0;
  float lit = step(litAt, cityHash(bi * 17.0 + level * 131.0 + sd * 7.31)) * noDoor;
  cityGlow = glow * lit * uNight * glassHere * w;
}
`;
