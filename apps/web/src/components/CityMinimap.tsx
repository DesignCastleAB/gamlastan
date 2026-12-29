"use client";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { CityData } from "@engine/city/osm-city";
import { groundAt } from "@engine/city/terrain";
import { overview, placeNames } from "@/lib/minimap";
import gamlaStan from "@world/gamla-stan.json";

const W = 216;
const H = 136;
const data = gamlaStan as unknown as CityData;
const city = overview(data, W, H);
const WATER = "#39718a";

/** Paint enough streets beyond the frame to pan by copying a small crop until we leave it. */
function paint(ctx: CanvasRenderingContext2D, x: number, z: number, scale: number, local: boolean) {
  const { width, height } = ctx.canvas;
  ctx.setTransform(scale, 0, 0, scale, width / 2 - x * scale, height / 2 - z * scale);
  ctx.fillStyle = WATER;
  ctx.fillRect(x - width / scale, z - height / scale, 2 * width / scale, 2 * height / scale);
  function path(points: [number, number][]) {
    ctx.beginPath();
    for (const [px, pz] of points) ctx.lineTo(px, pz);
    ctx.closePath();
  }
  ctx.fillStyle = "#e7dcc1";
  for (const island of data.islands) {
    path(island.outline);
    ctx.fill();
  }
  ctx.fillStyle = "#a3b98a";
  for (const green of data.greens ?? []) {
    path(green.outline);
    ctx.fill();
  }
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const st of data.streets) {
    if (!local && !st.road && !st.bridge) continue;
    ctx.beginPath();
    for (const [px, pz] of st.points) ctx.lineTo(px, pz);
    ctx.strokeStyle = st.road ? "#fff6dc" : "#f8edd4";
    ctx.lineWidth = Math.max(1 / scale, st.width);
    ctx.stroke();
  }
  ctx.fillStyle = local ? "#958577" : "#9b8b7b";
  ctx.strokeStyle = "#76695c";
  ctx.lineWidth = 0.6;
  for (const b of data.buildings) {
    if (b.minHeight > 0.5) continue;
    path(b.outline);
    ctx.fill();
    if (local) ctx.stroke();
  }
  if (local) {
    ctx.fillStyle = "#709469";
    ctx.beginPath();
    for (const { at: [tx, tz] } of data.trees ?? []) {
      ctx.moveTo(tx + 1.6, tz);
      ctx.arc(tx, tz, 1.6, 0, 2 * Math.PI);
    }
    ctx.fill();
  }
}

export function CityMinimap() {
  const map = useRef<HTMLCanvasElement>(null);
  const place = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const canvas = map.current!;
    const ctx = canvas.getContext("2d");
    const base = document.createElement("canvas");
    const paper = base.getContext("2d");
    if (!ctx || !paper) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.scale(dpr, dpr);
    base.width = canvas.width * 2;
    base.height = canvas.height * 2;
    const fwd = new THREE.Vector3();
    let cx = 0, cz = 0, scale = 0;
    let lastX = Infinity, lastZ = Infinity, lastAngle = Infinity;
    let locate: ReturnType<typeof placeNames> | undefined;
    let labelX = Infinity, labelZ = Infinity, nextLabel = 0;
    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const engine = window.__engine;
      if (!engine || engine.photoMode) return;
      const { mode, focus, camera } = engine;
      const local = mode !== "map";
      const next = mode === "walk" ? 1.65 : mode === "drive" ? 0.8 : city.scale;
      const x = local ? focus.x : city.x;
      const z = local ? focus.z : city.z;
      if (next !== scale) {
        canvas.title = mode === "map" ? "Click to fly here" : mode === "walk" ? "P · Open the map" : "Esc · Park and open the map";
        canvas.dataset.mode = mode;
      }
      if (next !== scale || (now >= nextLabel && Math.hypot(focus.x - labelX, focus.z - labelZ) >= 1)) {
        // Build after the engine has applied the road widths to the city.
        locate ??= placeNames(data);
        labelX = focus.x;
        labelZ = focus.z;
        nextLabel = now + 250;
        const name = locate(labelX, labelZ);
        if (place.current && place.current.textContent !== name) place.current.textContent = name;
      }
      camera.getWorldDirection(fwd);
      const angle = Math.atan2(fwd.x, -fwd.z);
      if (next === scale && Math.abs(focus.x - lastX) * scale < 0.1 && Math.abs(focus.z - lastZ) * scale < 0.1 && Math.abs(angle - lastAngle) < 0.002) return;
      lastX = focus.x;
      lastZ = focus.z;
      lastAngle = angle;
      if (scale !== next || Math.abs(cx - x) * scale > W / 2 || Math.abs(cz - z) * scale > H / 2) {
        scale = next;
        cx = x;
        cz = z;
        paint(paper, cx, cz, scale * dpr, local);
      }
      ctx.drawImage(base, (cx - x) * scale - W / 2, (cz - z) * scale - H / 2, W * 2, H * 2);
      ctx.save();
      ctx.translate(W / 2 + (focus.x - x) * scale, H / 2 + (focus.z - z) * scale);
      ctx.rotate(angle);
      // The fan follows the view even when looking sideways or reversing.
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, local ? 35 : 18, -Math.PI / 2 - 0.52, -Math.PI / 2 + 0.52);
      ctx.fillStyle = "rgba(25, 45, 59, .34)";
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(7, 7);
      ctx.lineTo(0, 4);
      ctx.lineTo(-7, 7);
      ctx.closePath();
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#142333";
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = "#ffbc40";
      ctx.fill();
      ctx.restore();
    };
    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="minimap" role="group" aria-label="Minimap">
      <canvas ref={map} aria-label="North is up" onClick={(e) => {
        const engine = window.__engine;
        if (engine?.mode === "walk") return void engine.walk(false);
        if (engine?.mode !== "map") return;
        const rect = e.currentTarget.getBoundingClientRect();
        const { x, z } = city.unproject(((e.clientX - rect.left) / rect.width) * W, ((e.clientY - rect.top) / rect.height) * H);
        const y = groundAt(x, z);
        engine.flyTo([x, y, z], [x + 45, y + 125, z + 65]);
      }} />
      <span className="minimap-north" aria-hidden="true">N</span>
      <div className="minimap-place">
        <svg width="13" height="16" viewBox="0 0 16 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M15 8c0 5-7 11-7 11S1 13 1 8a7 7 0 1 1 14 0Z" /><circle cx="8" cy="8" r="2.5" />
        </svg>
        <span ref={place}>Gamla Stan</span>
      </div>
    </div>
  );
}
