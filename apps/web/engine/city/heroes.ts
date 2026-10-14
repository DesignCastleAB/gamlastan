import * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import HEROES from "../../public/engine/tex/heroes.json";
import { lampLit } from "./lamp-light";
import { world } from "../render/uniforms";

/**
 * The famous buildings' own façades: Börshuset, Riddarhuset, the palace's
 * fronts, Storkyrkan's tower and the rest (scripts/city/heroes.mjs lists
 * them) — each the real building's elevation, drawn by Nano Banana Pro
 * (scripts/city/texgen.mjs), laid a few centimetres proud of its street wall
 * from the foot of the wall to the top of its walls, so the roof the city
 * builds sits on it. It covers the wall shader's window grid there, and the
 * city leaves its own mouldings, shopfronts and portals off those walls.
 *
 * All of them are one mesh, one material, one draw call. By night about a
 * third of their drawn windows glow (the atlas's alpha marks which), and the
 * street lanterns light them like any other wall.
 */
type XZ = [number, number];
type Piece = { uv: number[]; metres: number[] };
type Face = { id: number; name: string; edges: number[]; piece?: string; bays?: string; centre?: number[] };

const PIECES = HEROES.pieces as Record<string, Piece>;
const FACES = new Map<number, Face[]>();
for (const f of HEROES.faces as Face[]) {
  const list = FACES.get(f.id) ?? [];
  list.push(f);
  FACES.set(f.id, list);
}

/** how far proud of the wall a façade stands: in front of the plinth, the string course and the city's own pieces */
const PROUD = 0.12;

function signedArea(poly: XZ[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s / 2;
}

/** The edges a face runs over, first to last in the outline's order, wrapping round. */
function run(face: Face, count: number): number[] {
  const [first, last] = face.edges as [number, number];
  const out: number[] = [];
  for (let i = first % count; ; i = (i + 1) % count) {
    out.push(i);
    if (i === last || out.length >= count) break;
  }
  return out;
}

type Span = { from: number; to: number; piece: Piece };

export class HeroFacades {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uv: number[] = [];
  /** metres along and up the face, and the face's seed: each room's lamp a shade of its own */
  private readonly local: number[] = [];
  /** per building, the outline edges a hero façade covers */
  private readonly covered = new Map<number, Set<number>>();
  private material?: THREE.MeshStandardMaterial;

  /** Whether building `id` has a hero façade at all. */
  has(id: number): boolean {
    return FACES.has(id);
  }

  /** Whether edge `i` of building `id`'s outline wears a hero façade (the city then leaves its own dressing off it). */
  covers(id: number, i: number): boolean {
    let set = this.covered.get(id);
    if (!set) {
      const faces = FACES.get(id);
      if (!faces) return false;
      set = new Set<number>();
      for (const f of faces) for (let e = f.edges[0]!; e <= f.edges[1]!; e++) set.add(e);
      this.covered.set(id, set);
    }
    return set.has(i);
  }

  /** Lay a building's hero façades, if it has any, on its outline from `base` to `top`. */
  add(id: number, poly: XZ[], base: number, top: number) {
    const faces = FACES.get(id);
    if (!faces || poly.length < 3 || top - base < 1) return;
    const ccw = signedArea(poly) > 0;
    for (const [k, face] of faces.entries()) {
      const edges = run(face, poly.length);
      // the run unrolled: where along it each edge starts
      const starts: number[] = [];
      let length = 0;
      for (const i of edges) {
        starts.push(length);
        const [x1, z1] = poly[i]!;
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        length += Math.hypot(x2 - x1, z2 - z1);
      }
      if (length < 1) continue;
      const spans = this.spans(face, poly, edges, starts, length, top - base);
      const seed = (id % 9973) + k * 17.3;
      edges.forEach((i, e) => {
        const [x1, z1] = poly[i]!;
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.01) return;
        const n = new THREE.Vector3(z2 - z1, 0, -(x2 - x1)).normalize();
        if (!ccw) n.negate();
        const s0 = starts[e]!;
        const at = (s: number) => new THREE.Vector3(x1 + ((x2 - x1) * (s - s0)) / len + n.x * PROUD, 0, z1 + ((z2 - z1) * (s - s0)) / len + n.z * PROUD);
        for (const sp of spans) {
          const a = Math.max(s0, sp.from);
          const b = Math.min(s0 + len, sp.to);
          if (b - a < 1e-3) continue;
          const [u0, v0, u1, v1] = sp.piece.uv as [number, number, number, number];
          const u = (s: number) => u0 + ((u1 - u0) * (s - sp.from)) / (sp.to - sp.from);
          this.quad(at(a), at(b), n, base, top, u(a), u(b), v0, v1, a, b, seed);
        }
      });
    }
  }

  /** One stretch of façade from pa to pb, facing n, with its atlas u from ua to ub (the atlas's v runs down). */
  private quad(pa: THREE.Vector3, pb: THREE.Vector3, n: THREE.Vector3, base: number, top: number, ua: number, ub: number, v0: number, v1: number, sa: number, sb: number, seed: number) {
    // bottom-left, bottom-right, top-right, top-left as seen from the street
    const q: [THREE.Vector3, number, number, number, number][] = [
      [pa.clone().setY(base), ua, v1, sa, 0],
      [pb.clone().setY(base), ub, v1, sb, 0],
      [pb.clone().setY(top), ub, v0, sb, top - base],
      [pa.clone().setY(top), ua, v0, sa, top - base],
    ];
    // wound to face outward
    const e1 = q[1]![0].clone().sub(q[0]![0]);
    const e2 = q[2]![0].clone().sub(q[0]![0]);
    const order = e1.cross(e2).dot(n) >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    for (const j of order) {
      const [p, uu, vv, along, up] = q[j]!;
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push(uu, vv);
      this.local.push(along, up, seed);
    }
  }

  /** What covers where along a face: the piece stretched over it, or bays either side of the piece at its own width. */
  private spans(face: Face, poly: XZ[], edges: number[], starts: number[], length: number, height: number): Span[] {
    const out: Span[] = [];
    const piece = face.piece ? PIECES[face.piece] : undefined;
    const bays = face.bays ? PIECES[face.bays] : undefined;
    if (!bays) {
      if (piece) out.push({ from: 0, to: length, piece });
      return out;
    }
    // the bays' width at this wall's height, then as many whole ones as fit each stretch
    const bay = (bays.metres[0]! / bays.metres[1]!) * height;
    const fill = (from: number, to: number) => {
      const count = Math.max(1, Math.round((to - from) / bay));
      const w = (to - from) / count;
      for (let c = 0; c < count; c++) out.push({ from: from + c * w, to: from + (c + 1) * w, piece: bays });
    };
    if (!piece) {
      fill(0, length);
      return out;
    }
    // the centrepiece at its own proportions, centred where the face's centre point falls along the run
    const width = Math.min(length, (piece.metres[0]! / piece.metres[1]!) * height);
    let centre = length / 2;
    if (face.centre) {
      const [cx, cz] = face.centre as [number, number];
      let best = Infinity;
      edges.forEach((i, e) => {
        const [x1, z1] = poly[i]!;
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        const dx = x2 - x1;
        const dz = z2 - z1;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((cx - x1) * dx + (cz - z1) * dz) / l2));
        const d = Math.hypot(x1 + dx * t - cx, z1 + dz * t - cz);
        if (d < best) {
          best = d;
          centre = starts[e]! + t * Math.sqrt(l2);
        }
      });
    }
    const from = THREE.MathUtils.clamp(centre - width / 2, 0, length - width);
    if (from > 0.5) fill(0, from);
    out.push({ from, to: from + width, piece });
    if (length - from - width > 0.5) fill(from + width, length);
    return out;
  }

  /** The façades as one mesh, or null when no hero stands in the data. */
  mesh(renderer: THREE.WebGLRenderer, prepare: (m: THREE.Material) => void): THREE.Mesh | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("aHero", new THREE.Float32BufferAttribute(this.local, 3));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, this.makeMaterial(renderer, prepare));
    mesh.name = "gamla-stan:heroes";
    // the wall behind throws the shadow; the façade takes it
    mesh.receiveShadow = true;
    return mesh;
  }

  private makeMaterial(renderer: THREE.WebGLRenderer, prepare: (m: THREE.Material) => void) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.85, color: 0xb8b0a4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // its own loader, gone once the atlas is in: the city's is private to its materials
    const loader = new KTX2Loader().setTranscoderPath("/basis/").setWorkerLimit(1).detectSupport(renderer);
    loader.load(
      "/engine/tex/heroes.ktx2",
      (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 8;
        m.map = t;
        m.color.set(0xffffff);
        m.needsUpdate = true;
        loader.dispose();
      },
      undefined,
      () => loader.dispose(),
    );
    m.name = "city-heroes";
    m.customProgramCacheKey = () => "city-heroes";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = world.uNight;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 aHero;\nvarying vec3 vHero;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHero = aHero;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uNight;\nvarying vec3 vHero;")
        // the map's alpha is not transparency here but the windows lit after dark (scripts/city/heroes.mjs):
        // the wall stays opaque, and the glass is a little glossier than the render
        .replace(
          "#include <map_fragment>",
          /* glsl */ `float heroLit = 0.0;
          #ifdef USE_MAP
            vec4 heroTexel = texture2D(map, vMapUv);
            diffuseColor.rgb *= heroTexel.rgb;
            heroLit = heroTexel.a;
          #endif`,
        )
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.35, heroLit);")
        .replace(
          "#include <emissivemap_fragment>",
          /* glsl */ `#include <emissivemap_fragment>
          // warm lamplight behind the glass, a shade different room to room
          float heroRoom = fract(sin(floor(vHero.x / 3.0) * 12.9898 + floor(vHero.y / 3.2) * 78.233 + vHero.z) * 43758.5453);
          totalEmissiveRadiance += mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.8, 0.58), heroRoom) * 1.5 * heroLit * uNight;`,
        );
    };
    lampLit(m); // the street lanterns' light (city/lamp-light.ts)
    prepare(m);
    this.material = m;
    return m;
  }

  dispose() {
    this.material?.map?.dispose();
    this.material?.dispose();
  }
}
