"use client";
import { useEffect, useRef, useState } from "react";
import { createEngine, type Engine } from "@engine/index";
import type { CityData } from "@engine/city/osm-city";
import { lookUrl } from "@engine/actors/looks";
import type { RoadsData } from "@engine/city/road-plan";
import type { Garage } from "@engine/actors/garage";
import gamlaStanJson from "@world/gamla-stan.json";
import roadsJson from "@world/roads.json";
import carsJson from "@world/cars.json";
import type { Look as WireLook, PlayerState } from "@gamlastan/protocol";
import { useGame, type GameState } from "@/store/game";
import { perf } from "@/lib/perf";
import { connectPresence, type PresenceStatus } from "@/lib/presence";
import { useAuth } from "@/store/auth";
import { CityMinimap } from "./CityMinimap";
import { CityLoading } from "./CityLoading";
import { Hud } from "./Hud";

declare global {
  interface Window {
    /** the engine, for the probe and capture scripts */
    __engine?: Engine & { frameMs: () => number };
    /** the store, for the probe scripts */
    __game?: typeof useGame;
  }
}

/** the walker's state goes to the room this often (the server's tick), and at least every STATE_KEEP_MS even unchanged */
const STATE_EVERY_MS = 1000 / 15;
const STATE_KEEP_MS = 500;
/** a move this small, or a turn this small, is not worth a message */
const MOVED_M = 0.02;
const TURNED_RAD = 0.01;

/** the car driven last, for the next visit */
const CAR_KEY = "gamlastan-car";
const lastCar = () => {
  try {
    return localStorage.getItem(CAR_KEY);
  } catch {
    return null;
  }
};

/** the socket's state as the HUD names it (store/game.ts `Connection`) */
function connectionOf(status: PresenceStatus, attempt: number): GameState["connection"] {
  switch (status) {
    case "online":
      return "online";
    case "full":
      return "full";
    case "bad-name":
    case "error":
      return "error";
    case "closed":
      return "offline";
    case "connecting":
      // the first try is a wait; after a failure the player walks alone while the client keeps trying
      return attempt === 0 ? "connecting" : "offline";
  }
}

/**
 * The city's canvas: mounts the engine once, with the player's name and look
 * from the store, and shows the little the HUD needs — the key to press where
 * the walker stands, the credits owed for what is on screen, and the minimap.
 *
 * Nothing here re-renders while the city runs: the engine's status comes
 * back a few times a second into refs, not React state.
 */
export function EngineWorld() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const credits = useRef<HTMLDivElement>(null);
  const overlays = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLDivElement>(null);
  const dash = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    // Let the loading screen paint. Strict Mode's first mount is cancelled
    // before it builds a second city and starts a second set of downloads.
    let dispose: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      try {
        dispose = mount();
      } catch (e) {
        failed(e);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      dispose?.();
    };
  }, []);

  function failed(e: unknown) {
    console.error("[city] Could not start", e);
    setError(e instanceof Error ? e : new Error(String(e)));
  }

  function mount() {
    if (!canvas.current) return;
    const { name, look } = useGame.getState();
    const engine = createEngine(canvas.current, {
      gamlaStan: gamlaStanJson as unknown as CityData,
      roads: roadsJson as unknown as RoadsData,
      garage: carsJson as unknown as Garage,
      onLoadError: failed,
      car: lastCar(),
      onCar: (id) => {
        try {
          localStorage.setItem(CAR_KEY, id);
        } catch {
          /* no storage: the default next time */
        }
      },
      name,
      model: lookUrl(look),
    });

    let frameMs = 16.7;
    let started = false;
    let lastHint: string | null = null;
    const off = engine.onStatus((s) => {
      frameMs = s.frameMs;
      if (!started && engine.ready) {
        started = true;
        setReady(true);
      }
      if (overlays.current && overlays.current.hidden !== engine.photoMode) overlays.current.hidden = engine.photoMode;
      // the key to press where the walker stands (the car's door, the driver's seat)
      if (s.hint !== lastHint && hint.current) {
        lastHint = s.hint;
        hint.current.textContent = s.hint ?? "";
      }
      // at the wheel: speed, gear, revs, and the limit of the road
      if (dash.current) {
        dash.current.hidden = !s.drive;
        if (s.drive) {
          const { kmh, gear, rpm, redline, limit } = s.drive;
          const [speed, box, sign] = dash.current.querySelectorAll<HTMLElement>("[data-v]");
          speed!.textContent = String(Math.round(kmh));
          box!.textContent = gear ? `D${gear}` : "R";
          sign!.textContent = limit ? String(limit) : "";
          sign!.hidden = !limit;
          dash.current.classList.toggle("over", !!limit && kmh > limit + 3);
          dash.current.style.setProperty("--revs", Math.min(rpm / redline, 1).toFixed(3));
        }
      }
      perf.frameMs = s.frameMs;
      perf.ready = engine.ready;
    });

    // whoever modelled what is on screen is credited while it is there (the car, when there is one)
    let lastCredits = "";
    const creditsEvery = window.setInterval(() => {
      const text = engine.credits().join(" · ");
      if (text !== lastCredits && credits.current) {
        lastCredits = text;
        credits.current.textContent = text;
      }
    }, 1000);

    window.__engine = Object.assign(engine, { frameMs: () => frameMs });
    window.__game = useGame;

    const onPhoto = (e: Event) => {
      if (overlays.current) overlays.current.hidden = !!(e as CustomEvent<{ on?: boolean }>).detail?.on;
    };
    window.addEventListener("gamlastan:photo", onPhoto);

    // the chat box has the keyboard: the walker must not take WASD as steps
    engine.setTyping(useGame.getState().typing);
    const offTyping = useGame.subscribe((s, prev) => {
      if (s.typing !== prev.typing) engine.setTyping(s.typing);
    });

    // the room: everyone else in the square, over the presence server (lib/presence.ts)
    const game = useGame.getState();
    const roster = new Map<string, PlayerState>();
    const toStore = () => {
      // The server sends only the other players. The HUD includes us, too.
      const { selfId, name, look } = useGame.getState();
      const players = [...roster.values()].map((p) => ({ id: p.id, name: p.name, look: p.look }));
      if (selfId) players.unshift({ id: selfId, name, look });
      game.setPlayers(players);
    };
    const presence = connectPresence({
      name,
      look: look as WireLook,
      // signed in: the server names the walker after the account, whatever was typed
      token: useAuth.getState().token ?? undefined,
      onStatus: (status, attempt) => {
        const c = connectionOf(status, attempt);
        if (c !== "online") {
          useGame.getState().setConnection(c, c === "connecting" ? useGame.getState().selfId : null);
          if (c !== "connecting") useGame.getState().setSender(null);
        }
        if (c === "offline" || c === "error" || c === "full") {
          roster.clear();
          toStore();
          engine.setOthers([], presence.serverNow(), presence.serverNow());
        }
      },
      onWelcome: ({ id, name: roomName, players }) => {
        roster.clear();
        for (const p of players) roster.set(p.id, p);
        // the room may have numbered us, or used the account's name: the HUD follows
        if (roomName !== useGame.getState().name) useGame.getState().setName(roomName);
        useGame.getState().setConnection("online", id);
        toStore();
        useGame.getState().setSender((text) => presence.sendChat(text));
        engine.setOthers(others(), presence.serverNow(), presence.serverNow());
      },
      onPlayers: (players) => {
        roster.clear();
        for (const p of players) roster.set(p.id, p);
        toStore();
        engine.setOthers(others(), presence.serverNow(), presence.serverNow());
      },
      onSnapshot: (players, at) => {
        const me = presence.id;
        const out = [];
        for (const p of players) {
          if (p.id === me) continue;
          const known = roster.get(p.id);
          // someone the join message has not yet announced is drawn once it has
          if (!known) continue;
          out.push({ id: p.id, name: known.name, look: known.look, x: p.x, y: p.y, z: p.z, facing: p.f, anim: p.a, vehicle: p.vehicle });
        }
        engine.setOthers(out, at, presence.serverNow());
      },
      onChat: ({ id, name: who, text, at }) => {
        const mine = id === presence.id;
        useGame.getState().addMessage({ id: `${id}-${at}`, playerId: id, name: who, text, at, mine });
        if (!mine) engine.sayOther(id, text);
      },
    });
    /** the roster as the engine draws it, this player left out */
    const others = () => {
      const me = presence.id;
      const out = [];
      for (const p of roster.values()) if (p.id !== me) out.push({ id: p.id, name: p.name, look: p.look, x: p.x, y: p.y, z: p.z, facing: p.facing, anim: p.anim, vehicle: p.vehicle });
      return out;
    };

    // the walker's own state, fifteen times a second when it has changed, and now and then regardless
    let sent: { x: number; y: number; z: number; facing: number; anim: string; vehicle?: string; at: number } | null = null;
    const stateEvery = window.setInterval(() => {
      if (!presence.id) return;
      const s = engine.self();
      if (!s) return;
      const now = performance.now();
      const changed =
        !sent ||
        s.anim !== sent.anim ||
        s.vehicle !== sent.vehicle ||
        Math.abs(s.x - sent.x) > MOVED_M ||
        Math.abs(s.y - sent.y) > MOVED_M ||
        Math.abs(s.z - sent.z) > MOVED_M ||
        Math.abs(Math.atan2(Math.sin(s.facing - sent.facing), Math.cos(s.facing - sent.facing))) > TURNED_RAD;
      if (!changed && now - sent!.at < STATE_KEEP_MS) return;
      presence.sendState(s);
      sent = { ...s, at: now };
    }, STATE_EVERY_MS);

    return () => {
      window.clearInterval(creditsEvery);
      window.clearInterval(stateEvery);
      window.removeEventListener("gamlastan:photo", onPhoto);
      offTyping();
      presence.close();
      useGame.getState().setSender(null);
      useGame.getState().setConnection("offline", null);
      useGame.getState().setPlayers([]);
      off();
      engine.dispose();
      delete window.__engine;
      delete window.__game;
    };
  }

  return (
    <>
      <canvas ref={canvas} style={{ position: "fixed", inset: 0, width: "100%", height: "100%", display: "block" }} />
      <div ref={overlays}>
        <div ref={credits} className="city-credits" />
        <div ref={hint} className="city-hint" />
        <div ref={dash} className="city-dash" hidden>
          <b data-v="speed">0</b>
          <span>km/h</span>
          <i data-v="gear">D1</i>
          <em data-v="limit" hidden />
        </div>
        <CityMinimap />
      </div>
      <Hud />
      {!ready && <CityLoading error={error} />}
    </>
  );
}
