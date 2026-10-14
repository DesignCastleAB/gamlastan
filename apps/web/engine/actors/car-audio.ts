/**
 * The car's sound (actors/car.ts), synthesised with Web Audio: no samples to
 * load, nothing to license.
 *
 * - The engine: a flat six fires three times a revolution, so its note is
 *   rpm / 20 Hz — a sawtooth there, a square an octave down for the boxer's
 *   uneven rumble, a triangle an octave up for the induction's edge — through a
 *   low-pass that opens with the throttle and a soft clipper for grit. RPM is
 *   simulated: five gears spread over 0–115 km/h, up at 7000, down at 3200;
 *   standing still the throttle revs it free; wheelspin in a drift lets it
 *   flare. Lifting off from high revs crackles: short band-passed noise pops,
 *   scheduled at random for half a second.
 * - Tyre squeal: noise through two narrow band-passes near 2–3 kHz, its gain
 *   the rear tyres' slip (car.ts's `slip`), wavering a little.
 * - Wind and road: low-passed noise, rising with the square of speed; a
 *   rumble under it with speed.
 * - A thud for a collision, as loud as the impact was hard; a click for the
 *   door and the ignition.
 *
 * The context is made on the first `start()`, which the car calls on getting
 * in — a key press, so the browser allows sound. With `?drive=1` there has
 * been no gesture yet; the first key or click resumes it. Getting out, hiding
 * the tab or `M` silence it (M toggles, and is remembered for the session).
 */

const GEARS = [32, 55, 78, 98, 118].map((k) => k / 3.6);
const IDLE = 850;
const REDLINE = 7200;
const UP_AT = 7000;
const DOWN_AT = 3200;

export interface CarAudioInput {
  /** m/s along the nose */
  speed: number;
  /** 0..1 */
  throttle: number;
  /** 0..1: how much the rear tyres slide */
  slip: number;
  /** whether the wheels are on the ground */
  grounded: boolean;
}

export interface CarAudioState {
  context: AudioContextState | "none";
  muted: boolean;
  rpm: number;
  gear: number;
  engineGain: number;
  engineHz: number;
  squealGain: number;
  windGain: number;
  thuds: number;
}

export class CarAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private oscs: { osc: OscillatorNode; mult: number }[] = [];
  private squealGain: GainNode | null = null;
  private squealBands: BiquadFilterNode[] = [];
  private windGain: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private popBus: GainNode | null = null;

  private on = false;
  private muted = false;
  private rpm = IDLE;
  private gear = 0;
  private lastThrottle = 0;
  private crackle = 0;
  private thuds = 0;
  private t = 0;
  private readonly values = { engine: 0, squeal: 0, wind: 0, hz: 0 };

  constructor() {
    try {
      this.muted = sessionStorage.getItem("car-muted") === "1";
    } catch {
      /* no storage: not muted */
    }
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  /** Getting in: make (or wake) the context and fade the engine up. */
  start() {
    this.on = true;
    if (!this.ctx) this.build();
    this.resume();
    this.click(0.5);
    // the first gesture after a gestureless start (`?drive=1`) is when the browser lets it play
    window.addEventListener("keydown", this.onGesture);
    window.addEventListener("pointerdown", this.onGesture);
  }

  /** Getting out: a click, the engine off, the context asleep. */
  stop() {
    if (!this.on) return;
    this.on = false;
    this.click(0.4);
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
    window.setTimeout(() => {
      if (!this.on) void ctx.suspend().catch(() => {});
    }, 600);
  }

  toggleMute() {
    this.muted = !this.muted;
    try {
      sessionStorage.setItem("car-muted", this.muted ? "1" : "0");
    } catch {
      /* fine */
    }
    this.resume();
  }

  /** A collision: `dv` is the speed lost in the blow, m/s. */
  thud(dv: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || ctx.state !== "running") return;
    this.thuds++;
    const k = Math.min(dv / 14, 1);
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 180 + 500 * k;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.9 * k + 0.05, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.35 + 0.3 * k);
    src.connect(lp).connect(g).connect(this.master);
    src.start(now, Math.random() * 1.5, 0.8);
    // the body's own boom under it
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(90, now);
    o.frequency.exponentialRampToValueAtTime(38, now + 0.3);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.7 * k, now);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
    o.connect(og).connect(this.master);
    o.start(now);
    o.stop(now + 0.45);
  }

  /** Once a frame while driving. */
  update(dt: number, i: CarAudioInput) {
    this.t += dt;
    const ctx = this.ctx;
    if (!ctx || !this.on) return;
    // the gearbox: the gear the road speed wants, with room between up and down so it does not hunt
    const v = Math.max(Math.abs(i.speed), 0);
    const rpmIn = (g: number) => IDLE + ((REDLINE - IDLE) * v) / GEARS[g]!;
    if (this.gear < GEARS.length - 1 && rpmIn(this.gear) > UP_AT) this.gear++;
    else if (this.gear > 0 && rpmIn(this.gear) < DOWN_AT && rpmIn(this.gear - 1) < UP_AT - 400) this.gear--;
    let target = rpmIn(this.gear);
    // standing (or crawling) the clutch is in: the throttle revs it free
    if (v < 3) target = Math.max(target, IDLE + i.throttle * 3600);
    // a sliding rear lets the revs flare with the throttle
    target += i.slip * i.throttle * 1600;
    if (!i.grounded) target += i.throttle * 1500;
    target = Math.min(target, REDLINE + 200);
    const rate = target > this.rpm ? 9 : 5;
    this.rpm += (target - this.rpm) * (1 - Math.exp(-rate * dt));
    // a lift-off from high revs: half a second of crackle
    if (this.lastThrottle > 0.5 && i.throttle < 0.1 && this.rpm > 3800) this.crackle = 0.55;
    this.lastThrottle = i.throttle;
    this.crackle = Math.max(0, this.crackle - dt);
    if (this.crackle > 0 && Math.random() < dt * 22) this.pop();

    const now = ctx.currentTime;
    const hz = this.rpm / 20;
    for (const o of this.oscs) o.osc.frequency.setTargetAtTime(hz * o.mult, now, 0.02);
    const load = 0.25 + 0.75 * i.throttle;
    this.engineFilter!.frequency.setTargetAtTime(420 + this.rpm * 0.28 + 1600 * i.throttle, now, 0.05);
    const engine = 0.13 * (0.45 + 0.55 * load) * (0.7 + 0.3 * (this.rpm / REDLINE));
    this.engineGain!.gain.setTargetAtTime(engine, now, 0.05);
    // the squeal wavers: two bands drifting against each other
    const squeal = 0.32 * Math.pow(Math.max(0, i.slip), 1.4);
    this.squealGain!.gain.setTargetAtTime(squeal, now, 0.04);
    this.squealBands[0]!.frequency.setTargetAtTime(2100 + 180 * Math.sin(this.t * 7.3), now, 0.05);
    this.squealBands[1]!.frequency.setTargetAtTime(2950 + 240 * Math.sin(this.t * 4.1 + 1), now, 0.05);
    const s = Math.min(v / 28, 1.2);
    const wind = 0.22 * s * s;
    this.windGain!.gain.setTargetAtTime(wind, now, 0.1);
    this.rumbleGain!.gain.setTargetAtTime(i.grounded ? 0.12 * s : 0, now, 0.1);
    this.values.engine = engine;
    this.values.squeal = squeal;
    this.values.wind = wind;
    this.values.hz = hz;
  }

  get state(): CarAudioState {
    return {
      context: this.ctx?.state ?? "none",
      muted: this.muted,
      rpm: this.rpm,
      gear: this.gear + 1,
      engineGain: this.values.engine,
      engineHz: this.values.hz,
      squealGain: this.values.squeal,
      windGain: this.values.wind,
      thuds: this.thuds,
    };
  }

  dispose() {
    this.on = false;
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("keydown", this.onGesture);
    window.removeEventListener("pointerdown", this.onGesture);
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  // ---- the graph -----------------------------------------------------------

  private build() {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    // a gentle limiter, so a thud over a squeal over the engine never clips
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(ctx.destination);

    // two seconds of white noise, shared by every noisy voice (each starts it at its own offset)
    const n = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let k = 0; k < n; k++) d[k] = Math.random() * 2 - 1;
    const loop = (offset: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.start(0, offset);
      return src;
    };

    // engine
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.Q.value = 2.2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClip(2.2);
    const mix = ctx.createGain();
    mix.gain.value = 0.6;
    for (const [type, mult, gain] of [
      ["sawtooth", 1, 0.55],
      ["square", 0.5, 0.35],
      ["triangle", 2, 0.25],
      ["sawtooth", 1.505, 0.12],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = (IDLE / 20) * mult;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(mix);
      osc.start();
      this.oscs.push({ osc, mult });
    }
    mix.connect(shaper).connect(this.engineFilter).connect(this.engineGain).connect(this.master);

    // crackle on the overrun
    this.popBus = ctx.createGain();
    this.popBus.gain.value = 1;
    this.popBus.connect(this.master);

    // squeal
    this.squealGain = ctx.createGain();
    this.squealGain.gain.value = 0;
    const sq = loop(0.3);
    for (const [f, q] of [
      [2100, 9],
      [2950, 11],
    ] as const) {
      const b = ctx.createBiquadFilter();
      b.type = "bandpass";
      b.frequency.value = f;
      b.Q.value = q;
      sq.connect(b).connect(this.squealGain);
      this.squealBands.push(b);
    }
    this.squealGain.connect(this.master);

    // wind and road
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    const wl = ctx.createBiquadFilter();
    wl.type = "bandpass";
    wl.frequency.value = 700;
    wl.Q.value = 0.4;
    loop(0.9).connect(wl).connect(this.windGain).connect(this.master);
    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;
    const rl = ctx.createBiquadFilter();
    rl.type = "lowpass";
    rl.frequency.value = 140;
    loop(1.4).connect(rl).connect(this.rumbleGain).connect(this.master);
  }

  private resume() {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const audible = this.on && !this.muted && document.visibilityState === "visible";
    if (audible) {
      void ctx.resume().catch(() => {});
      this.master.gain.setTargetAtTime(0.8, ctx.currentTime, 0.15);
    } else {
      this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
      if (!this.on || document.visibilityState !== "visible") void ctx.suspend().catch(() => {});
    }
  }

  /** a door or the ignition: a short click */
  private click(level: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || this.muted) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const b = ctx.createBiquadFilter();
    b.type = "bandpass";
    b.frequency.value = 1800;
    b.Q.value = 3;
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    // straight to the output: the master may still be fading up (or down)
    src.connect(b).connect(g).connect(ctx.destination);
    src.start(now, Math.random(), 0.08);
  }

  /** one crackle of unburnt fuel in the exhaust */
  private pop() {
    const ctx = this.ctx;
    if (!ctx || !this.popBus || !this.noise) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const b = ctx.createBiquadFilter();
    b.type = "bandpass";
    b.frequency.value = 350 + Math.random() * 900;
    b.Q.value = 1.5;
    const g = ctx.createGain();
    const peak = 0.25 + Math.random() * 0.35;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(peak, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.05 + Math.random() * 0.04);
    src.connect(b).connect(g).connect(this.popBus);
    src.start(now, Math.random() * 1.8, 0.12);
  }

  private readonly onGesture = () => {
    if (this.ctx?.state === "suspended") this.resume();
    if (this.ctx?.state === "running") {
      window.removeEventListener("keydown", this.onGesture);
      window.removeEventListener("pointerdown", this.onGesture);
    }
  };

  private readonly onVisibility = () => this.resume();
}

/** a tanh curve: warm saturation, never a hard clip */
function softClip(drive: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const c = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const x = (k / (n - 1)) * 2 - 1;
    c[k] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return c;
}
