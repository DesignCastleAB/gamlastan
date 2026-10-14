"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DEFAULT_LOOK, LOOK_NAMES, lookUrl, type Look } from "@engine/actors/looks";
import { useGame } from "@/store/game";

/**
 * The door to the town: a name, a figure to walk as, and a button. The figure
 * turns slowly on one small canvas of its own — the engine makes its own WebGL
 * context the moment this unmounts, so everything here is let go on the way out.
 */
const NAME_KEY = "gamlastan.name";
const LOOK_KEY = "gamlastan.look";
const NAME_MIN = 2;
const NAME_MAX = 20;

/** what the picker calls each file */
const LABELS: Record<Look, string> = { remy: "Remy", eve: "Eve", ch02: "Stina", ch04: "Erik", ch09: "Maja", walker: "Walker" };

function remembered(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode, blocked storage: the choice just is not kept */
  }
}

function isLook(s: string | null): s is Look {
  return !!s && (LOOK_NAMES as string[]).includes(s);
}

export function Landing() {
  const setName = useGame((s) => s.setName);
  const setLook = useGame((s) => s.setLook);
  const setPhase = useGame((s) => s.setPhase);

  const [name, setNameText] = useState("");
  const [look, setLookState] = useState<Look>(DEFAULT_LOOK);
  const [loading, setLoading] = useState<Look | null>(null);
  const [failed, setFailed] = useState<Look | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const [noGl, setNoGl] = useState(false);

  // what was chosen last time
  useEffect(() => {
    const n = remembered(NAME_KEY);
    if (n) setNameText(n.slice(0, NAME_MAX));
    const l = remembered(LOOK_KEY);
    if (isLook(l)) setLookState(l);
  }, []);

  // the turntable lives as long as the page does; a browser without WebGL gets a note instead of a figure
  useEffect(() => {
    if (!stageRef.current) return;
    let s: Stage;
    try {
      s = new Stage(stageRef.current);
    } catch (e) {
      console.warn("[landing] no WebGL for the turntable:", e);
      setNoGl(true);
      return;
    }
    stage.current = s;
    return () => {
      stage.current = null;
      s.dispose();
    };
  }, []);

  // the chosen figure onto the turntable
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    let gone = false;
    setLoading(look);
    setFailed(null);
    s.show(look)
      .then(() => {
        if (!gone) setLoading(null);
      })
      .catch((e: unknown) => {
        console.warn(`[landing] ${look}:`, e);
        if (!gone) {
          setLoading(null);
          setFailed(look);
        }
      });
    return () => {
      gone = true;
    };
  }, [look]);

  const clean = name.trim().replace(/\s+/g, " ");
  const ready = clean.length >= NAME_MIN && clean.length <= NAME_MAX;

  const walkIn = useCallback(() => {
    if (!ready) return;
    remember(NAME_KEY, clean);
    remember(LOOK_KEY, look);
    setName(clean);
    setLook(look);
    setPhase("playing");
  }, [ready, clean, look, setName, setLook, setPhase]);

  const pick = (l: Look) => {
    setLookState(l);
    remember(LOOK_KEY, l);
  };

  return (
    <main className="landing">
      <div className="landing-card">
        <header className="landing-head">
          <h1>Gamla Stan</h1>
          <p>Walk the real old town of Stockholm. Pick who you are.</p>
        </header>

        <div ref={stageRef} className="landing-stage" aria-live="polite" aria-label={`${LABELS[look]}, turning slowly`}>
          {noGl && <span className="landing-stage-note">no WebGL here: {LABELS[look]} it is, unseen</span>}
          {!noGl && loading && <span className="landing-stage-note">loading {LABELS[loading]}…</span>}
          {!noGl && failed && !loading && <span className="landing-stage-note">could not load {LABELS[failed]}</span>}
        </div>

        <div className="landing-looks" role="radiogroup" aria-label="Who you walk as">
          {LOOK_NAMES.map((l) => (
            <button key={l} type="button" role="radio" aria-checked={l === look} className={l === look ? "is-picked" : undefined} onClick={() => pick(l)}>
              {LABELS[l]}
            </button>
          ))}
        </div>

        <form
          className="landing-form"
          onSubmit={(e) => {
            e.preventDefault();
            walkIn();
          }}
        >
          <label htmlFor="landing-name">Your name</label>
          <input
            id="landing-name"
            type="text"
            autoComplete="nickname"
            spellCheck={false}
            maxLength={NAME_MAX}
            placeholder="2 to 20 letters"
            value={name}
            onChange={(e) => setNameText(e.target.value)}
          />
          <button type="submit" className="landing-go" disabled={!ready}>
            Walk in
          </button>
        </form>

        <p className="landing-keys">WASD walk · Shift run · Space jump · mouse look · Enter chat · P map</p>
      </div>
    </main>
  );
}

/* ---- the turntable ----------------------------------------------------- */

/** how fast the figure turns, radians a second */
const TURN = 0.45;

class Stage {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly table = new THREE.Group();
  private readonly loader: GLTFLoader;
  private readonly ktx2: KTX2Loader;
  private last = performance.now();
  private readonly cache = new Map<Look, Promise<GLTF>>();
  private readonly resize: ResizeObserver;
  private mixer: THREE.AnimationMixer | null = null;
  private shown: Look | null = null;
  private raf = 0;
  private disposed = false;
  private announced = new Set<Look>();

  /** its own canvas, made and removed here: React's dev double mount must never hand a lost context to the second stage */
  private readonly canvas: HTMLCanvasElement;

  constructor(private readonly host: HTMLElement) {
    const canvas = document.createElement("canvas");
    this.canvas = canvas;
    host.prepend(canvas);
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    } catch (e) {
      canvas.remove();
      throw e;
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
    this.camera.position.set(0, 1.05, 4.0);
    this.camera.lookAt(0, 0.92, 0);

    // a soft sky over a dark floor, a warm key from the front-left and a cool rim from behind
    this.scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x2b2420, 1.1));
    const key = new THREE.DirectionalLight(0xfff0dc, 2.4);
    key.position.set(-2.5, 4, 3);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 1.4);
    rim.position.set(2, 3, -3);
    this.scene.add(rim);
    this.scene.add(this.table);

    this.ktx2 = new KTX2Loader().setTranscoderPath("/basis/").detectSupport(this.renderer);
    this.loader = new GLTFLoader().setKTX2Loader(this.ktx2).setMeshoptDecoder(MeshoptDecoder);

    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(host);
    this.fit();
    this.raf = requestAnimationFrame(this.frame);
  }

  private fit() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private readonly frame = () => {
    if (this.disposed) return;
    const t = performance.now();
    const dt = Math.min((t - this.last) / 1000, 0.1);
    this.last = t;
    this.table.rotation.y += dt * TURN;
    this.mixer?.update(dt);
    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this.frame);
  };

  private load(look: Look): Promise<GLTF> {
    let p = this.cache.get(look);
    if (!p) {
      p = this.loader.loadAsync(lookUrl(look)).then((g) => {
        dress(g.scene, g.animations);
        return g;
      });
      this.cache.set(look, p);
    }
    return p;
  }

  /** Put this figure on the table, idling; the one there goes back to the shelf. */
  async show(look: Look): Promise<void> {
    const g = await this.load(look);
    if (this.disposed || this.shown === look) return;
    this.table.clear();
    this.mixer?.stopAllAction();
    this.shown = look;
    this.table.add(g.scene);
    const idle = g.animations.find((c) => c.name === "idle") ?? g.animations[0];
    this.mixer = new THREE.AnimationMixer(g.scene);
    if (idle) this.mixer.clipAction(idle).reset().play();
    if (!this.announced.has(look)) {
      this.announced.add(look);
      const h = new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3()).y;
      console.info(`[landing] ${look} on the turntable (${h.toFixed(2)} m, ${g.animations.map((c) => c.name).join("/") || "no clips"})`);
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    this.mixer?.stopAllAction();
    this.table.clear();
    for (const p of this.cache.values())
      p.then((g) => {
        g.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.geometry.dispose();
          for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
            const s = mat as THREE.MeshStandardMaterial;
            for (const t of [s.map, s.normalMap, s.roughnessMap, s.metalnessMap, s.emissiveMap, s.aoMap]) t?.dispose();
            s.dispose();
          }
        });
      }, () => {});
    this.ktx2.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}

/**
 * Mixamo exports everything blended, double-sided and half metal; a person is
 * cloth and skin, drawn opaque (the same pass actors/walker.ts makes). And the
 * clips carry the hips in centimetres about zero where the rig stands them in
 * metres (actors/characters.ts `fixHips`): without it the idle sinks the
 * figure through the floor.
 */
function dress(scene: THREE.Object3D, clips: THREE.AnimationClip[]) {
  const seen = new Set<THREE.Material>();
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.frustumCulled = false;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (seen.has(mat)) return;
    seen.add(mat);
    mat.transparent = false;
    mat.depthWrite = true;
    mat.metalness = 0;
    mat.metalnessMap = null;
    if (/hair|lash/i.test(mat.name + mesh.name)) {
      mat.alphaTest = 0.5;
      mat.side = THREE.DoubleSide;
    } else mat.side = THREE.FrontSide;
    mat.needsUpdate = true;
  });

  let hips: THREE.Object3D | undefined;
  scene.traverse((o) => {
    if (!hips && o.name.endsWith("Hips")) hips = o;
  });
  if (!hips) return;
  const rest = hips.position;
  // hips already in metres: every clip keeps them near the rest height
  let metres = true;
  for (const clip of clips) {
    const v = clip.tracks.find((t) => t.name.endsWith("Hips.position"))?.values;
    if (v) for (let i = 1; i < v.length; i += 3) if (v[i]! < rest.y * 0.25 || v[i]! > rest.y * 1.75) metres = false;
  }
  if (metres) return;
  for (const clip of clips) {
    const track = clip.tracks.find((t) => t.name.endsWith("Hips.position"));
    if (!track) continue;
    const v = track.values;
    const restAt = [rest.x, rest.y, rest.z];
    for (let axis = 0; axis < 3; axis++) {
      let pinned = true;
      for (let i = axis; i < v.length; i += 3) if (Math.abs(v[i]! - restAt[axis]!) > 1e-4) pinned = false;
      if (pinned) continue;
      for (let i = axis; i < v.length; i += 3) v[i] = restAt[axis]! + v[i]! / 100;
    }
  }
}
