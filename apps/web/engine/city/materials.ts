import * as THREE from "three";
import { loadersFor } from "../core/loaders";
import { world } from "../render/uniforms";
import { contactShadows } from "../render/contacts";
import { lampLit } from "./lamp-light";
import { weathered, type Weathering } from "./weathered";
import { STATE_FRAGMENT, WALL_FRAGMENT, WALL_NORMAL, WALL_PARS, WALL_VERTEX } from "./wall-shader";

/**
 * The city's surfaces: photo-scanned CC0 materials (public/engine/tex,
 * scripts/city/textures.mjs), mapped by UVs the city builder writes in metres.
 *
 * The walls carry the house: `aWall` (x: its storey height, from the mapped
 * floor count, y: the wall's top, z: the building's seed) lets the fragment
 * shader lay a window grid over every façade — each house its own bays,
 * window proportions, joinery colour, piano nobile and attic, above a 4 m
 * ground floor with doors — recessed, with lit reveals, a room behind every
 * pane, and the weather on the render (city/wall-shader.ts), lit at night.
 * Six hundred buildings get their façades for the cost of one draw call.
 */
export type CityRole = "plaster" | "cobble" | "tile" | "metal" | "copper" | "brick" | "stone" | "wood" | "quay" | "grass" | "bed" | "asphalt";

/** Metres one texture repeat covers; the builder divides its metre UVs by this (city/osm-city.ts). */
export const TEX_SCALE: Record<CityRole, number> = { plaster: 2.5, cobble: 2.2, tile: 2.2, metal: 2.5, copper: 2.5, brick: 1.8, stone: 2.4, wood: 2, quay: 2.4, grass: 2, bed: 2, asphalt: 2 };

/** What rain and snow do to each surface (city/weathered.ts). */
const WEATHER: Partial<Record<CityRole, Weathering>> = {
  asphalt: { porous: 0.45, puddles: true, snow: 0.35 },
  cobble: { porous: 0.4, puddles: true, snow: 0.62 },
  stone: { porous: 0.38, puddles: true, snow: 0.8 },
  grass: { porous: 0.25, snow: 1 },
  bed: { porous: 0.3, snow: 0.9 },
  tile: { porous: 0.25, snow: 0.92 },
  metal: { porous: 0.1, snow: 0.88 },
  copper: { porous: 0.1, snow: 0.8 },
};

const WINDOWS = /* glsl */ `
varying vec2 vCityUv; // metres: along the façade, up from the ground
varying vec3 vWall;
// the house's state (city/wall-shader.ts SURFACE, LIGHTS): x its surface, y its lights; 0 is the city's own
varying vec2 vCond;
uniform float uNight;
float cityHash(float n) { return fract(sin(n) * 43758.5453); }
vec3 cityGlow = vec3(0.0);
// 1 inside a rectangle of half-size h centred on 0, softened by aa
float box2(vec2 p, vec2 h, float aa) { vec2 d = abs(p) - h; return 1.0 - smoothstep(-aa, aa, max(d.x, d.y)); }
float condNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = cityHash(i.x + i.y * 57.0);
  float b = cityHash(i.x + 1.0 + i.y * 57.0);
  float c = cityHash(i.x + (i.y + 1.0) * 57.0);
  float d = cityHash(i.x + 1.0 + (i.y + 1.0) * 57.0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`;

/** smooth value noise, 0..1, for the ground's broad variation */
const GROUND_NOISE = /* glsl */ `
float groundHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float groundNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(groundHash(i), groundHash(i + vec2(1.0, 0.0)), f.x), mix(groundHash(i + vec2(0.0, 1.0)), groundHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

export class CityMaterials {
  private readonly loader;
  private readonly made = new Map<CityRole, THREE.MeshStandardMaterial>();

  /**
   * `sets` picks, per role, which texture set to load: the scanned one (`cobble`) or another
   * built beside it, such as the drawn `cobble_gen` (scripts/city/ground.mjs).
   */
  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly prepare: (m: THREE.Material) => void = () => {},
    private readonly sets: Partial<Record<CityRole, string>> = {},
    /** the wet street mirrors the town (render/mirror.ts) */
    private readonly mirror = false,
  ) {
    this.loader = loadersFor(renderer).textures;
  }

  /** Load one map and hand it to `use` when it arrives; the material draws plain until then. */
  private tex(role: CityRole, map: "color" | "normal" | "rough", srgb: boolean, use: (t: THREE.Texture) => void) {
    this.loader.load(`/engine/tex/${this.sets[role] ?? role}_${map}.ktx2`, (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      use(t);
    });
  }

  get(role: CityRole): THREE.MeshStandardMaterial {
    let m = this.made.get(role);
    if (m) return m;
    m = new THREE.MeshStandardMaterial({
      roughness: 1,
      // tin is a metal; old copper is its patina, which is not
      metalness: role === "metal" ? 0.35 : role === "copper" ? 0.1 : 0,
      vertexColors: true,
    });
    // the ground is laid in layers a few centimetres apart — island stone, then lawns and beds, then
    // setts, then asphalt — which at a distance fall within one depth step and flicker; each layer is
    // pulled forward a fixed amount in depth over the one beneath, so the right one always wins
    const LAYER: Partial<Record<CityRole, number>> = { grass: 1, bed: 1, cobble: 2, asphalt: 3 };
    const layer = LAYER[role];
    if (layer) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -layer;
      m.polygonOffsetUnits = -layer * 2;
    }
    const mat = m;
    const set = (key: "map" | "normalMap" | "roughnessMap") => (t: THREE.Texture) => {
      mat[key] = t;
      mat.needsUpdate = true;
    };
    this.tex(role, "color", true, set("map"));
    this.tex(role, "normal", false, set("normalMap"));
    this.tex(role, "rough", false, set("roughnessMap"));
    m.name = `city-${role}`;
    const walls = role === "plaster" || role === "brick";
    m.customProgramCacheKey = () => `city-${role}`;
    // the ground: one tile repeats every two metres, which from a distance reads as a grid; a slow
    // variation in brightness and warmth over tens of metres (worn paths, damp, patched stone) breaks it
    if (role === "cobble" || role === "stone" || role === "grass")
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec2 vGroundXZ;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGroundXZ = (modelMatrix * vec4(position, 1.0)).xz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\nvarying vec2 vGroundXZ;\n${GROUND_NOISE}`)
          .replace(
            "#include <map_fragment>",
            /* glsl */ `#include <map_fragment>
            {
              float broad = groundNoise(vGroundXZ * 0.035);
              float fine = groundNoise(vGroundXZ * 0.19 + 17.0);
              float v = broad * 0.7 + fine * 0.3;
              diffuseColor.rgb *= 0.82 + 0.34 * v;
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.06, 1.0, 0.92), smoothstep(0.55, 0.9, fine));
            }`,
          );
      };
    // asphalt: two scales of the same picture, turned against each other so no tile shows; the stones in it,
    // paler where the binder has worn; patches laid later and darker, and the cracks sealed with tar. The paint
    // and the wheels' tracks are meshes of their own (city/roads.ts)
    if (role === "asphalt")
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec2 vGroundXZ;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGroundXZ = (modelMatrix * vec4(position, 1.0)).xz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\nvarying vec2 vGroundXZ;\nfloat tarSeal = 0.0;\n${GROUND_NOISE}`)
          .replace(
            "#include <map_fragment>",
            /* glsl */ `
            #ifdef USE_MAP
            {
              vec4 near1 = texture2D(map, vMapUv);
              vec4 near2 = texture2D(map, mat2(0.80, 0.60, -0.60, 0.80) * vMapUv * 0.37 + 0.31);
              diffuseColor *= mix(near1, near2, 0.25 + 0.5 * groundNoise(vGroundXZ * 0.31));
            }
            #endif
            {
              float far = clamp(length(vViewPosition) / 60.0, 0.0, 1.0);
              float broad = groundNoise(vGroundXZ * 0.045);
              float grit = groundHash(floor(vGroundXZ * 70.0));
              diffuseColor.rgb *= 0.80 + 0.32 * broad + (grit - 0.5) * 0.22 * (1.0 - far);
              // a patch: a square of newer asphalt, some twenty metres from the next, its joint sealed
              vec2 cell = floor(vGroundXZ / 17.0);
              vec2 in17 = vGroundXZ - (cell + 0.25 + 0.5 * vec2(groundHash(cell + 3.0), groundHash(cell + 9.0))) * 17.0;
              float turnP = groundHash(cell + 5.0) * 1.5;
              in17 = mat2(cos(turnP), sin(turnP), -sin(turnP), cos(turnP)) * in17;
              vec2 half17 = vec2(0.7 + 2.2 * groundHash(cell + 1.0), 0.5 + 0.9 * groundHash(cell + 2.0));
              float dP = max(abs(in17.x) - half17.x, abs(in17.y) - half17.y);
              if (groundHash(cell) > 0.62) {
                diffuseColor.rgb *= 1.0 - 0.3 * (1.0 - smoothstep(-0.02, 0.02, dP));
                tarSeal = 1.0 - smoothstep(0.02, 0.045, abs(dP));
              }
              // cracks: where a slow noise crosses its middle, here and there
              float crack = abs(groundNoise(vGroundXZ * 0.42 + groundNoise(vGroundXZ * 2.1) * 0.35) - 0.5);
              float where = smoothstep(0.55, 0.75, groundNoise(vGroundXZ * 0.07 + 40.0));
              tarSeal = max(tarSeal, (1.0 - smoothstep(0.004, 0.011, crack)) * where) * (1.0 - far);
              diffuseColor.rgb *= 1.0 - 0.62 * tarSeal;
            }`,
          )
          .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor * (0.92 + 0.12 * groundNoise(vGroundXZ * 1.3)), 0.38, tarSeal);");
      };
    if (walls)
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uNight = world.uNight;
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute vec2 aMeters;\nattribute vec3 aWall;\nattribute vec2 aCond;\nvarying vec2 vCityUv;\nvarying vec3 vWall;\nvarying vec2 vCond;\nvarying vec3 vWallPos;\nvarying vec3 vWallN;")
          .replace("#include <begin_vertex>", `#include <begin_vertex>\nvCityUv = aMeters;\nvWall = aWall;\nvCond = aCond;\n${WALL_VERTEX}`);
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\n${WINDOWS}\n${WALL_PARS}`)
          // the grid is laid after the texture and before lighting: roughness is set here too, and the
          // reveals' and sills' normals, which replace the normal map's once it has been read (city/wall-shader.ts)
          .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${STATE_FRAGMENT}\n${WALL_FRAGMENT}`)
          .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${WALL_NORMAL}`)
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += cityGlow;");
      };
    const wx = WEATHER[role];
    if (wx) weathered(m, wx, this.mirror);
    if (wx?.puddles || role === "grass" || role === "bed") contactShadows(m);
    lampLit(m); // the street lanterns' light (city/lamp-light.ts)
    this.prepare(m);
    this.made.set(role, m);
    return m;
  }

  private readonly laid: THREE.MeshStandardMaterial[] = [];

  /** Road paint: thermoplastic white with glass in it, worn through to the stones, lost under snow (city/roads.ts). */
  paint(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.78, 0.78, 0.75), roughness: 0.5, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -10 });
    this.flat(m, "paint", /* glsl */ `
      float chips = wearNoise(vWearPos * 6.0) * 0.6 + wearNoise(vWearPos * 21.0) * 0.4;
      float old = wearNoise(vWearPos * 0.11 + 9.0);
      diffuseColor.a *= smoothstep(0.12 + 0.24 * old, 0.3 + 0.3 * old, chips) * (0.92 - 0.25 * old) * (1.0 - 0.85 * uSnowP);
      diffuseColor.rgb *= 0.86 + 0.2 * chips;`);
    return m;
  }

  /** Where the wheels run: the asphalt polished and darkened, and in snow the two tracks they keep open. */
  tracks(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.018, 0.018, 0.02), roughness: 0.55, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
    this.flat(m, "tracks", /* glsl */ `
      float edgeT = 1.0 - smoothstep(0.35, 1.0, abs(vWearUv.x));
      float patchy = 0.55 + 0.6 * wearNoise(vWearPos * 0.23) + 0.25 * (wearNoise(vWearPos * 5.0) - 0.5);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.05, 0.055), uSnowP);
      diffuseColor.a *= edgeT * patchy * mix(0.11, 0.75, uSnowP);`);
    return m;
  }

  private flat(m: THREE.MeshStandardMaterial, name: string, body: string) {
    m.name = `city-${name}`;
    m.customProgramCacheKey = () => `city-${name}`;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowP = world.uSnow;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vWearUv;\nvarying vec2 vWearPos;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWearUv = uv;\nvWearPos = position.xz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\nuniform float uSnowP;\nvarying vec2 vWearUv;\nvarying vec2 vWearPos;\n${GROUND_NOISE.replace(/ground(Hash|Noise)/g, "wear$1")}`)
        .replace("#include <map_fragment>", `{ ${body} }`);
    };
    weathered(m, { porous: 0.3 }, false);
    lampLit(m);
    this.prepare(m);
    this.laid.push(m);
  }

  private leaf?: THREE.MeshStandardMaterial;
  private leafShadow?: THREE.MeshDepthMaterial;
  private wood?: THREE.MeshStandardMaterial;

  /**
   * The linden's leaf cards (city/grove.ts): the drawn clusters, cut out by
   * their alpha, lit from both sides. The crown sways — more the higher a card
   * sits and the harder the wind — each tree on its own phase.
   */
  leaves(): THREE.MeshStandardMaterial {
    if (this.leaf) return this.leaf;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.7, alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: true });
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.45, side: THREE.DoubleSide });
    this.loader.load("/engine/tex/foliage.ktx2", (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      m.map = t;
      depth.map = t;
      m.needsUpdate = true;
      depth.needsUpdate = true;
    });
    m.name = "city-leaves";
    m.customProgramCacheKey = () => "city-leaves";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = world.uTime;
      shader.uniforms.uWind = world.uWind;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uTime;\nuniform float uWind;")
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `#include <begin_vertex>
          {
            #if defined(USE_INSTANCING)
              float phase = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
            #elif defined(USE_BATCHING)
              float phase = batchingMatrix[3].x * 0.37 + batchingMatrix[3].z * 0.23;
            #else
              float phase = 0.0;
            #endif
            float reach = clamp((position.y - 3.0) / 6.0, 0.0, 1.0);
            float sway = (sin(uTime * 1.1 + phase) + 0.4 * sin(uTime * 2.7 + phase * 1.7 + position.x)) * (0.05 + 0.25 * uWind) * reach;
            transformed.x += sway;
            transformed.z += sway * 0.5;
            transformed.y += 0.03 * sin(uTime * 3.1 + position.x * 2.0 + phase) * reach;
          }`,
        );
    };
    lampLit(m);
    this.prepare(m);
    this.leaf = m;
    this.leafShadow = depth;
    return m;
  }

  /** The leaf cards' shadow: cut out like the leaves, so the ground under a linden is dappled, not squared. */
  leafDepth(): THREE.MeshDepthMaterial {
    this.leaves();
    return this.leafShadow!;
  }

  /** Linden bark, drawn and made to tile (scripts/city/ground.mjs, `bark_gen`); the trunks' uvs are in repeats. */
  bark(): THREE.MeshStandardMaterial {
    if (this.wood) return this.wood;
    // the drawn bark is pale in daylight; linden bark reads dark grey-brown against the plaster
    const m = new THREE.MeshStandardMaterial({ roughness: 1, color: new THREE.Color(0.5, 0.46, 0.42) });
    const set = (key: "map" | "normalMap" | "roughnessMap", srgb: boolean) =>
      this.loader.load(`/engine/tex/bark_gen_${key === "map" ? "color" : key === "normalMap" ? "normal" : "rough"}.ktx2`, (t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        m[key] = t;
        m.needsUpdate = true;
      });
    set("map", true);
    set("normalMap", false);
    set("roughnessMap", false);
    m.name = "city-bark";
    lampLit(m);
    this.prepare(m);
    this.wood = m;
    return m;
  }

  private facade?: THREE.MeshStandardMaterial;

  /**
   * The drawn façade pieces — shopfronts and portals (scripts/city/texgen.mjs,
   * facades.mjs) — laid a hand's breadth proud of the walls. Cut out by their
   * alpha; the shops' windows keep a little warm light after dark (`aShop`).
   */
  facades(): THREE.MeshStandardMaterial {
    if (this.facade) return this.facade;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.75, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.loader.load("/engine/tex/facades.ktx2", (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      m.map = t;
      m.needsUpdate = true;
    });
    m.name = "city-facades";
    m.customProgramCacheKey = () => "city-facades";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uLamp = world.uLamp;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aShop;\nvarying float vShop;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvShop = aShop;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uLamp;\nvarying float vShop;")
        // after dark a lit shop: its brighter pixels (windows, the lamps behind them) glow warm
        .replace(
          "#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * smoothstep(0.25, 0.7, dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15))) * step(0.5, vShop) * smoothstep(1.14, 1.2, vShop) * uLamp * 1.6;",
        );
    };
    lampLit(m);
    this.prepare(m);
    this.facade = m;
    return m;
  }

  dispose() {
    for (const m of this.laid) m.dispose();
    this.leaf?.map?.dispose();
    this.leaf?.dispose();
    this.leafShadow?.dispose();
    this.wood?.map?.dispose();
    this.wood?.normalMap?.dispose();
    this.wood?.roughnessMap?.dispose();
    this.wood?.dispose();
    this.facade?.map?.dispose();
    this.facade?.dispose();
    for (const m of this.made.values()) {
      m.map?.dispose();
      m.normalMap?.dispose();
      m.roughnessMap?.dispose();
      m.dispose();
    }
  }
}
