// Fake players for smoke tests: pnpm --filter server bots -- --n 20 --url ws://localhost:4100
// Each bot joins with a random look and name, wanders Stortorget at walking speed,
// pauses now and then, and says something once a minute.

import { WebSocket } from "ws";
import { LOOKS, SPAWN, decode, encode, type Anim, type ClientMsg } from "@gamlastan/protocol";

const WALK_SPEED = 1.4; // m/s
const STEP_MS = 100; // 10 Hz, under statePerSecond
const WANDER_RADIUS = 18; // metres from the square's middle before turning back
const CHAT_EVERY_MS = 60_000;

const FIRST_NAMES = [
  "Anna", "Erik", "Maja", "Oskar", "Elsa", "Lars", "Freja", "Nils", "Saga", "Axel",
  "Ingrid", "Gustav", "Astrid", "Hugo", "Linnea", "Viktor", "Ebba", "Olle", "Wilma", "Sven",
];
const LINES = [
  "hej!", "vilken fin dag", "anyone seen the palace?", "the cobbles are slippery", "fika?",
  "which way to Västerlånggatan", "hello from the square", "nice hat", "brb", "look at that tower",
];

interface Args {
  n: number;
  url: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { n: 10, url: "ws://localhost:4100" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--n" && next !== undefined) {
      args.n = Math.max(1, Number(next) || 1);
      i++;
    } else if (a === "--url" && next !== undefined) {
      args.url = next;
      i++;
    }
  }
  return args;
}

const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

class Bot {
  private ws: WebSocket;
  private x = SPAWN.x;
  private z = SPAWN.z;
  private heading = rand(0, Math.PI * 2);
  private anim: Anim = "walk";
  private pausedUntil = 0;
  private stepTimer: NodeJS.Timeout | null = null;
  private chatTimer: NodeJS.Timeout | null = null;
  private pauseTimer: NodeJS.Timeout | null = null;

  constructor(
    readonly index: number,
    readonly name: string,
    url: string,
  ) {
    this.ws = new WebSocket(url);
    this.ws.on("open", () => this.send({ t: "join", name, look: pick(LOOKS) }));
    this.ws.on("message", (data) => this.onMessage(data.toString()));
    this.ws.on("close", (code, reason) => {
      this.stop();
      console.log(`[bot ${index}] ${name} closed (${code} ${reason.toString()})`);
    });
    this.ws.on("error", (err) => console.error(`[bot ${index}] ${name} error: ${err.message}`));
  }

  private send(msg: ClientMsg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }

  private onMessage(text: string) {
    const msg = decode(text);
    if (!msg) return;
    if (msg.t === "welcome") {
      this.x = msg.spawn.x;
      this.z = msg.spawn.z;
      console.log(`[bot ${this.index}] ${this.name} in as ${msg.id} with ${msg.players.length} others`);
      this.start();
    } else if (msg.t === "error") {
      console.error(`[bot ${this.index}] ${this.name} error from server: ${msg.reason}`);
    }
  }

  private start() {
    this.stepTimer = setInterval(() => this.step(), STEP_MS);
    this.scheduleChat(rand(5_000, CHAT_EVERY_MS));
    this.schedulePause();
  }

  private scheduleChat(delay: number) {
    this.chatTimer = setTimeout(() => {
      this.send({ t: "chat", text: pick(LINES) });
      this.scheduleChat(CHAT_EVERY_MS);
    }, delay);
  }

  private schedulePause() {
    this.pauseTimer = setTimeout(() => {
      this.pausedUntil = Date.now() + rand(2_000, 6_000);
      this.anim = "idle";
      this.schedulePause();
    }, rand(8_000, 25_000));
  }

  private step() {
    const now = Date.now();
    if (now < this.pausedUntil) {
      this.anim = "idle";
    } else {
      this.anim = "walk";
      // Drift the heading, and steer home when too far out.
      this.heading += rand(-0.3, 0.3);
      const dx = this.x - SPAWN.x;
      const dz = this.z - SPAWN.z;
      if (Math.hypot(dx, dz) > WANDER_RADIUS) {
        this.heading = Math.atan2(-dz, -dx) + rand(-0.4, 0.4);
      }
      const d = WALK_SPEED * (STEP_MS / 1000);
      this.x += Math.cos(this.heading) * d;
      this.z += Math.sin(this.heading) * d;
    }
    // `facing` is the walker's: 0 along +z, turning towards +x; the heading above is a maths angle from +x
    this.send({ t: "state", x: this.x, y: 0, z: this.z, facing: Math.atan2(Math.cos(this.heading), Math.sin(this.heading)), anim: this.anim });
  }

  stop() {
    if (this.stepTimer) clearInterval(this.stepTimer);
    if (this.chatTimer) clearTimeout(this.chatTimer);
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.stepTimer = this.chatTimer = this.pauseTimer = null;
  }

  close() {
    this.stop();
    this.ws.close();
  }
}

const { n, url } = parseArgs(process.argv.slice(2));
console.log(`[bots] spawning ${n} bots against ${url}`);

const bots: Bot[] = [];
for (let i = 0; i < n; i++) {
  const name = `${pick(FIRST_NAMES)} ${i + 1}`;
  // Stagger joins a little so the server sees a trickle, not a burst.
  setTimeout(() => bots.push(new Bot(i, name, url)), i * 150);
}

const shutdown = () => {
  console.log("[bots] closing");
  for (const b of bots) b.close();
  setTimeout(() => process.exit(0), 300);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
