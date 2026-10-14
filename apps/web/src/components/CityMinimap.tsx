"use client";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { CityData } from "@engine/city/osm-city";
import { isRoad } from "@engine/city/osm-city";
import gamlaStan from "@world/gamla-stan.json";

/**
 * The minimap of Gamla Stan, drawn from the same OpenStreetMap data the city
 * is built from (world/gamla-stan.json): the islands on the water, the parks,
 * the main roads and every house. North is up. The camera's wedge is drawn on
 * top each frame; over the map, a click flies the view there.
 */
const W = 210;
const H = 150;
const PAD = 6;
const data = gamlaStan as unknown as CityData;
const _fwd = new THREE.Vector3();

export function CityMinimap() {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);

  const proj = useMemo(() => {
    const all = data.islands.flatMap((i) => i.outline);
    const xs = all.map((p) => p[0]);
    const zs = all.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minZ = Math.min(...zs);
    const scale = Math.min((W - PAD * 2) / (Math.max(...xs) - minX), (H - PAD * 2) / (Math.max(...zs) - minZ));
    const ox = (W - (Math.max(...xs) - minX) * scale) / 2;
    const oz = (H - (Math.max(...zs) - minZ) * scale) / 2;
    return {
      scale,
      px: (x: number) => ox + (x - minX) * scale,
      py: (z: number) => oz + (z - minZ) * scale,
      unproject: (u: number, v: number) => ({ x: minX + (u - ox) / scale, z: minZ + (v - oz) / scale }),
    };
  }, []);

  /* ---- the map, painted once ---- */
  useEffect(() => {
    const canvas = baseRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const poly = (ring: readonly (readonly [number, number])[]) => {
      ctx.beginPath();
      ring.forEach(([x, z], i) => (i ? ctx.lineTo(proj.px(x), proj.py(z)) : ctx.moveTo(proj.px(x), proj.py(z))));
      ctx.closePath();
    };
    ctx.fillStyle = "#2f6f93";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#cfc8ba";
    for (const isl of data.islands) {
      poly(isl.outline);
      ctx.fill();
    }
    ctx.fillStyle = "#7fae62";
    for (const g of data.greens ?? []) {
      poly(g.outline);
      ctx.fill();
    }
    ctx.strokeStyle = "#5b5f66";
    ctx.lineWidth = 1.2;
    for (const st of data.streets) {
      if (!isRoad(st)) continue;
      ctx.beginPath();
      st.points.forEach(([x, z], i) => (i ? ctx.lineTo(proj.px(x), proj.py(z)) : ctx.moveTo(proj.px(x), proj.py(z))));
      ctx.stroke();
    }
    ctx.fillStyle = "#8d8577";
    for (const b of data.buildings) {
      if (b.minHeight > 0.5) continue;
      poly(b.outline);
      ctx.fill();
    }
  }, [proj]);

  /* ---- the camera wedge, redrawn per frame ---- */
  useEffect(() => {
    const ctx = overRef.current?.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const engine = window.__engine;
      if (!engine) return;
      const cam = engine.camera;
      ctx.clearRect(0, 0, W, H);
      cam.getWorldDirection(_fwd);
      const heading = Math.atan2(_fwd.x, _fwd.z);
      const reach = Math.min(400, Math.max(30, cam.position.distanceTo(engine.target)));
      const cx = proj.px(cam.position.x);
      const cy = proj.py(cam.position.z);
      const l = reach * proj.scale;
      const spread = 0.8;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.sin(heading - spread / 2) * l, cy + Math.cos(heading - spread / 2) * l);
      ctx.lineTo(cx + Math.sin(heading + spread / 2) * l, cy + Math.cos(heading + spread / 2) * l);
      ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
      // the player, when on foot
      const w = engine.walker;
      const [px, , pz] = w.state === "on" ? w.position : [cam.position.x, 0, cam.position.z];
      ctx.beginPath();
      ctx.arc(proj.px(px), proj.py(pz), 2.6, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [proj]);

  return (
    <div
      className="minimap"
      title="click to fly there (over the map)"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const { x, z } = proj.unproject(((e.clientX - rect.left) / rect.width) * W, ((e.clientY - rect.top) / rect.height) * H);
        // from the south-east and above, looking down at the spot
        window.__engine?.flyTo([x, 2, z], [x + 70, 90, z + 100]);
      }}
    >
      <canvas ref={baseRef} width={W} height={H} />
      <canvas ref={overRef} width={W} height={H} className="minimap-over" />
    </div>
  );
}
