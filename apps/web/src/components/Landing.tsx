"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DEFAULT_LOOK, LOOK_NAMES, lookUrl, type Look } from "@engine/actors/looks";
import type { Look as WireLook } from "@gamlastan/protocol";
import { useGame } from "@/store/game";
import { useAuth } from "@/store/auth";

/**
 * The door to the town: a name, a figure to walk as, and a button. The figure
 * turns slowly on one small canvas of its own — the engine makes its own WebGL
 * context the moment this unmounts, so everything here is let go on the way out.
 *
 * Under the name sits the account: a folded "Keep this name" that asks for an
 * e-mail and sends a magic link; the link comes back here as `?token=`, which
 * is traded for a session on mount and wiped from the URL. Signed in, the name
 * field is the account's and locked.
 */
const NAME_KEY = "gamlastan.name";
const LOOK_KEY = "gamlastan.look";
const NAME_MIN = 2;
const NAME_MAX = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** what the server's error words mean to the player */
const ERRORS: Record<string, string> = {
  "name-taken": "That name belongs to another account. Pick another, or use the address it was kept with.",
  rate: "Too many links for now. Try again in an hour.",
  "bad-email": "That does not look like an e-mail address.",
  "bad-link": "That link has been used or has expired. Ask for a new one.",
  "mail-failed": "The mail could not be sent. Try again in a moment.",
  network: "The server could not be reached.",
};

/** `?token=…` or `#token=…`, as the magic link brings it; null when the URL has none */
function tokenFromUrl(): string | null {
  const search = new URLSearchParams(window.location.search).get("token");
  if (search) return search;
  const hash = window.location.hash.replace(/^#/, "");
  return new URLSearchParams(hash).get("token");
}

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

  const auth = useAuth();
  const signedIn = auth.status === "signed-in" && auth.user !== null;
  const [keepOpen, setKeepOpen] = useState(false);
  const [email, setEmail] = useState("");

  // what was chosen last time
  useEffect(() => {
    const n = remembered(NAME_KEY);
    if (n) setNameText(n.slice(0, NAME_MAX));
    const l = remembered(LOOK_KEY);
    if (isLook(l)) setLookState(l);
  }, []);

  // a magic link landed here: trade its token for a session and take it off the URL; otherwise ask about the stored one
  useEffect(() => {
    const token = tokenFromUrl();
    if (token) {
      window.history.replaceState(null, "", window.location.pathname);
      void useAuth.getState().verify(token);
    } else void useAuth.getState().check();
  }, []);

  // signed in, the name is the account's
  useEffect(() => {
    if (signedIn && auth.user) {
      setNameText(auth.user.name);
      remember(NAME_KEY, auth.user.name);
      setKeepOpen(false);
    }
  }, [signedIn, auth.user]);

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

  const clean = signedIn && auth.user ? auth.user.name : name.trim().replace(/\s+/g, " ");
  const ready = clean.length >= NAME_MIN && clean.length <= NAME_MAX && auth.status !== "checking";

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

  const emailClean = email.trim();
  const canSend = ready && EMAIL_RE.test(emailClean) && !auth.sending;
  const sendLink = () => {
    if (!canSend) return;
    remember(NAME_KEY, clean);
    void auth.signIn(emailClean, clean, look as WireLook);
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
            value={signedIn && auth.user ? auth.user.name : name}
            readOnly={signedIn}
            aria-describedby="landing-account"
            onChange={(e) => {
              if (signedIn) return;
              setNameText(e.target.value);
              if (auth.pendingEmail || auth.error) auth.dismiss();
            }}
          />
          <div id="landing-account" className="landing-account">
            {signedIn && auth.user && (
              <p>
                Signed in as <b>{auth.user.name}</b> ·{" "}
                <button type="button" className="landing-link" onClick={() => void auth.signOut()}>
                  sign out
                </button>
              </p>
            )}
            {auth.status === "checking" && <p>Checking who you are…</p>}
            {auth.status === "guest" && !keepOpen && !auth.pendingEmail && (
              <p>
                <button type="button" className="landing-link" onClick={() => setKeepOpen(true)}>
                  Keep this name
                </button>
                {auth.error && (
                  <>
                    {" "}
                    <span className="landing-account-error">{ERRORS[auth.error] ?? "Something went wrong."}</span>
                  </>
                )}
              </p>
            )}
            {auth.status === "guest" && keepOpen && !auth.pendingEmail && (
              <>
                <p>Get a link by mail and the name <b>{clean || "you pick"}</b> is yours on every visit.</p>
                <div className="landing-account-form">
                  <input
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    placeholder="your@email.se"
                    aria-label="Your e-mail"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        sendLink();
                      }
                    }}
                  />
                  <button type="button" disabled={!canSend} onClick={sendLink}>
                    {auth.sending ? "Sending…" : "Send me a link"}
                  </button>
                </div>
                {auth.error && <p className="landing-account-error">{ERRORS[auth.error] ?? "Something went wrong."}</p>}
              </>
            )}
            {auth.status === "guest" && auth.pendingEmail && (
              <>
                <p>
                  Check your mail at <b>{auth.pendingEmail}</b>: the link signs you in here and keeps the name <b>{clean}</b>.{" "}
                  <button type="button" className="landing-link" onClick={() => auth.dismiss()}>
                    never mind
                  </button>
                </p>
                {auth.devLink && (
                  <p className="landing-account-dev">
                    Development: <a href={auth.devLink}>open the link</a>
                  </p>
                )}
              </>
            )}
          </div>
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
