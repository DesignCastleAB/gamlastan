import type { Camera } from "three";
import type { CityData } from "../city/osm-city";
import { world } from "../render/uniforms";

type Point = { readonly x: number; readonly z: number };
type Loop = "harbour" | "square" | "rain";
type Clip = Loop | "steps" | "gull";
const clips: Clip[] = ["steps", "square", "rain", "harbour", "gull"];
const falloff = (distance: number, reach: number) => Math.max(0, 1 - distance / reach) ** 2;

/** Distance to the closest point on an island edge, including the middle of long quays. */
export function shore(data: Pick<CityData, "islands">, p: Point) {
  let nearest = Infinity, dx = 0, dz = 0;
  for (const { outline } of data.islands) {
    for (let i = 0; i < outline.length; i++) {
      const [ax, az] = outline[i]!;
      const [bx, bz] = outline[(i + 1) % outline.length]!;
      const x = bx - ax, z = bz - az;
      const t = Math.min(1, Math.max(0, ((p.x - ax) * x + (p.z - az) * z) / (x * x + z * z || 1)));
      const a = ax + x * t - p.x, b = az + z * t - p.z;
      const d = a * a + b * b;
      if (d < nearest) {
        nearest = d;
        dx = a;
        dz = b;
      }
    }
  }
  return { distance: Math.sqrt(nearest), dx, dz };
}

export function crowdLevel(distance: number, night: number, wet: number) {
  return falloff(Math.max(0, distance - 11), 58) * (1 - 0.63 * night) * (1 - 0.55 * wet);
}

/** Ambient beds are mixed at 5 Hz. Foot contacts come directly from the animation. */
export class CityAudio {
  private ctx?: AudioContext;
  private output?: GainNode;
  private readonly buffers = new Map<Clip, AudioBuffer>();
  private readonly loops = new Map<Loop, { gain: GainNode; pan: StereoPannerNode }>();
  private readonly abort = new AbortController();
  private nextMix = 0;
  private bellAt = 9;
  private gullAt = 4;
  private hornAt = 5;
  private lastStep = -1;
  private steps = 0;
  private muted = false;

  constructor(private readonly data: CityData, private readonly soft: (x: number, z: number) => boolean, private readonly crowd: boolean) {
    try { this.muted = localStorage.getItem("gamlastan.quiet") === "1"; } catch { /* private browsing */ }
    window.addEventListener("pointerdown", this.wake);
    window.addEventListener("keydown", this.wake);
    document.addEventListener("visibilitychange", this.visibility);
    if (navigator.userActivation?.hasBeenActive) this.wake();
  }

  private readonly wake = () => {
    if (this.muted || document.hidden || !window.AudioContext) return;
    if (!this.ctx) {
      let ctx: AudioContext;
      try { ctx = new AudioContext(); } catch { return; }
      this.ctx = ctx;
      const out = this.output = ctx.createGain();
      out.gain.value = 0;
      out.connect(ctx.destination);
      for (const key of clips) void this.load(ctx, out, key);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
  };

  private async load(ctx: AudioContext, out: GainNode, key: Clip) {
    try {
      const response = await fetch(`/engine/audio/${key}.${key === "steps" ? "wav" : "mp3"}`, { signal: this.abort.signal });
      if (!response.ok) return;
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      if (this.abort.signal.aborted) return;
      this.buffers.set(key, buffer);
      if (key === "steps" || key === "gull") return;
      const source = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
      source.buffer = buffer;
      source.loop = true;
      gain.gain.value = 0;
      source.connect(pan).connect(gain).connect(out);
      source.start(0, Math.random() * buffer.duration);
      this.loops.set(key, { gain, pan });
    } catch { /* A missing clip leaves the other layers playable. */ }
  }

  private readonly visibility = () => {
    if (document.hidden || this.muted) {
      if (this.output) this.output.gain.value = 0;
      void this.ctx?.suspend().catch(() => {});
    } else {
      this.nextMix = 0;
      this.wake();
    }
  };

  toggle() {
    this.muted = !this.muted;
    try { localStorage.setItem("gamlastan.quiet", this.muted ? "1" : "0"); } catch { /* optional */ }
    this.visibility();
    window.dispatchEvent(new CustomEvent("gamlastan:sound", { detail: !this.muted }));
  }

  private play(key: Clip, volume: number, pan: number, rate: number, offset = 0, duration?: number) {
    const ctx = this.ctx, buffer = this.buffers.get(key);
    if (!ctx || !buffer || !this.output || this.muted || ctx.state !== "running") return;
    const source = ctx.createBufferSource(), gain = ctx.createGain(), stereo = ctx.createStereoPanner();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    gain.gain.value = volume;
    stereo.pan.value = pan;
    source.connect(stereo).connect(gain).connect(this.output);
    source.start(0, offset, duration);
  }

  step(at: Point, speed: number, foot: number, landing: boolean) {
    if (!this.buffers.has("steps") || this.muted) return;
    this.lastStep = (this.lastStep + 1 + Math.floor(Math.random() * 5)) % 6;
    const soft = this.soft(at.x, at.z) ? 1 : world.uSnow.value;
    const level = (landing ? 0.55 : 0.28 + Math.min(0.14, speed * 0.03)) * (1 - 0.48 * soft);
    const rate = (landing ? 0.79 : 0.95) + Math.random() * 0.1 - soft * 0.18;
    this.play("steps", level, foot ? 0.11 : -0.11, rate, this.lastStep * 0.4, 0.4);
    this.steps++;
  }

  /** One bell strike with independently decaying, slightly inharmonic partials. */
  private bell(ctx: AudioContext, pan: number, level: number) {
    const stereo = ctx.createStereoPanner();
    stereo.pan.value = pan;
    stereo.connect(this.output!);
    const t = ctx.currentTime;
    for (const [hz, strength, tail] of [[147, 0.4, 7], [294, 1, 6], [351, 0.46, 5], [440, 0.23, 4], [589, 0.45, 3], [817, 0.19, 1.8], [1227, 0.11, 0.8]] as const) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = hz;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(strength * level, t + 0.033);
      g.gain.exponentialRampToValueAtTime(0.00001, t + tail);
      o.connect(g).connect(stereo);
      o.start(t);
      o.stop(t + tail);
    }
  }

  private horn(ctx: AudioContext, pan: number, level: number) {
    const stereo = ctx.createStereoPanner();
    stereo.pan.value = pan;
    stereo.connect(this.output!);
    const t = ctx.currentTime;
    for (const hz of [128, 192, 256, 384, 512]) {
      const o = ctx.createOscillator(), gain = ctx.createGain();
      o.frequency.setValueAtTime(hz, t);
      o.frequency.linearRampToValueAtTime(hz * 0.984, t + 1.35);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(level * 128 / hz, t + 0.11);
      gain.gain.setTargetAtTime(0, t + 1.17, 0.23);
      o.connect(gain).connect(stereo);
      o.start(t);
      o.stop(t + 3.5);
    }
  }

  update(p: Point, camera: Camera, mode: "walk" | "drive" | "map", ferry: Point) {
    const ctx = this.ctx;
    if (!ctx || this.muted || document.hidden || ctx.state !== "running" || ctx.currentTime < this.nextMix) return;
    const now = ctx.currentTime;
    this.nextMix = now + 0.2;
    this.output!.gain.setTargetAtTime(mode === "walk" ? 0.82 : mode === "drive" ? 0.35 : 0.14, now, 0.18);
    const right = camera.matrixWorld.elements;
    const pan = (x: number, z: number) => 0.75 * (x * right[0]! + z * right[2]!) / Math.max(6, Math.hypot(x, z));
    const { distance, dx, dz } = shore(this.data, p);
    const wet = world.uWet.value, night = world.uNight.value;
    const mix = (key: Loop, level: number, pos = 0) => {
      const loop = this.loops.get(key);
      loop?.gain.gain.setTargetAtTime(level, now, 0.65);
      loop?.pan.pan.setTargetAtTime(pos, now, 0.25);
    };
    mix("harbour", 0.6 * falloff(distance, 83), pan(dx, dz) * 0.65);
    mix("rain", wet * 0.78);
    mix("square", this.crowd ? 0.36 * crowdLevel(Math.hypot(p.x, p.z), night, wet) : 0, pan(-13 - p.x, 6 - p.z) * 0.55);
    if (now > this.gullAt && distance < 95 && mode !== "map") {
      this.play("gull", 0.45 * (1 - 0.72 * night), pan(dx, dz), 0.83 + Math.random() * 0.32);
      this.gullAt = now + 21 + Math.random() * 42;
    }
    const vesselDistance = Math.hypot(ferry.x - p.x, ferry.z - p.z);
    if (now > this.hornAt && vesselDistance < 115 && mode !== "map") {
      this.horn(ctx, pan(ferry.x - p.x, ferry.z - p.z), 0.061 * falloff(vesselDistance, 165));
      this.hornAt = now + 130;
    }
    if (now > this.bellAt) {
      const x = -37 - p.x, z = -83 - p.z;
      this.bell(ctx, pan(x, z), 0.043 * falloff(Math.hypot(x, z), 550));
      this.bellAt = now + 115 + Math.random() * 80;
    }
  }

  get state() {
    return { muted: this.muted, context: this.ctx?.state, loaded: this.buffers.size, steps: this.steps };
  }

  dispose() {
    this.abort.abort();
    window.removeEventListener("pointerdown", this.wake);
    window.removeEventListener("keydown", this.wake);
    document.removeEventListener("visibilitychange", this.visibility);
    void this.ctx?.close().catch(() => {});
  }
}
