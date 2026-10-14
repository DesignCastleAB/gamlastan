"use client";
import { useEffect, useRef } from "react";
import { createEngine, type Engine } from "@engine/index";
import type { CityData } from "@engine/city/osm-city";
import { lookUrl } from "@engine/actors/looks";
import gamlaStanJson from "@world/gamla-stan.json";
import { useGame } from "@/store/game";
import { perf } from "@/lib/perf";
import { CityMinimap } from "./CityMinimap";

declare global {
  interface Window {
    /** the engine, for the probe and capture scripts */
    __engine?: Engine & { frameMs: () => number };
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
  const hint = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!canvas.current) return;
    const { name, look } = useGame.getState();
    const engine = createEngine(canvas.current, { gamlaStan: gamlaStanJson as unknown as CityData, name, model: lookUrl(look) });

    let frameMs = 16.7;
    let lastHint: string | null = null;
    const off = engine.onStatus((s) => {
      frameMs = s.frameMs;
      // the key to press where the walker stands (the car's door, the driver's seat)
      if (s.hint !== lastHint && hint.current) {
        lastHint = s.hint;
        hint.current.textContent = s.hint ?? "";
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

    return () => {
      window.clearInterval(creditsEvery);
      off();
      engine.dispose();
      delete window.__engine;
    };
  }, []);

  return (
    <>
      <canvas ref={canvas} style={{ position: "fixed", inset: 0, width: "100%", height: "100%", display: "block" }} />
      <div ref={credits} className="city-credits" />
      <div ref={hint} className="city-hint" />
      <CityMinimap />
    </>
  );
}
