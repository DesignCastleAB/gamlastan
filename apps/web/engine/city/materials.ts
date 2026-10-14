import * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { world } from "../render/uniforms";
import { lampLit } from "./lamp-light";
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
  private readonly loader: KTX2Loader;
  private readonly made = new Map<CityRole, THREE.MeshStandardMaterial>();

  /**
   * `sets` picks, per role, which texture set to load: the scanned one (`cobble`) or another
   * built beside it, such as the drawn `cobble_gen` (scripts/city/ground.mjs).
   */
  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly prepare: (m: THREE.Material) => void = () => {},
    private readonly sets: Partial<Record<CityRole, string>> = {},
  ) {
    this.loader = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(renderer);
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
    // a road's paint: edge lines 30 cm in from the kerb, a dashed centre line on a road wide enough
    // for two lanes — worn where the wheels run, in the road's own frame (aMeters: along, across; aWall.x: half width)
    if (role === "asphalt")
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute vec2 aMeters;\nattribute vec3 aWall;\nvarying vec2 vRoad;\nvarying float vHalf;\nvarying vec2 vGroundXZ;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRoad = aMeters;\nvHalf = aWall.x;\nvGroundXZ = (modelMatrix * vec4(position, 1.0)).xz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\nvarying vec2 vRoad;\nvarying float vHalf;\nvarying vec2 vGroundXZ;\n${GROUND_NOISE}`)
          .replace(
            "#include <roughnessmap_fragment>",
            /* glsl */ `#include <roughnessmap_fragment>
            {
              float across = abs(vRoad.y);
              float aa = fwidth(across) + 0.01;
              float edge = vHalf > 2.5 ? smoothstep(vHalf - 0.45 - aa, vHalf - 0.45, across) * (1.0 - smoothstep(vHalf - 0.3, vHalf - 0.3 + aa, across)) : 0.0;
              float dash = step(mod(vRoad.x, 9.0), 4.5);
              float centre = vHalf >= 3.5 ? (1.0 - smoothstep(0.06, 0.06 + aa, across)) * dash : 0.0;
              float wear = 0.55 + 0.45 * groundNoise(vGroundXZ * 0.9);
              float paint = max(edge, centre) * wear;
              diffuseColor.rgb = mix(diffuseColor.rgb * (0.9 + 0.2 * groundNoise(vGroundXZ * 0.05)), vec3(0.82, 0.82, 0.78), paint);
              roughnessFactor = mix(roughnessFactor, 0.55, paint);
            }`,
          );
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
    lampLit(m); // the street lanterns' light (city/lamp-light.ts)
    this.prepare(m);
    this.made.set(role, m);
    return m;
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
      shader.uniforms.uNight = world.uNight;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aShop;\nvarying float vShop;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvShop = aShop;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uNight;\nvarying float vShop;")
        // after dark a lit shop: its brighter pixels (windows, the lamps behind them) glow warm
        .replace(
          "#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * smoothstep(0.25, 0.7, dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15))) * step(0.5, vShop) * smoothstep(1.14, 1.2, vShop) * uNight * 1.6;",
        );
    };
    lampLit(m);
    this.prepare(m);
    this.facade = m;
    return m;
  }

  dispose() {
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
    this.loader.dispose();
  }
}
