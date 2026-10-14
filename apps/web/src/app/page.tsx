"use client";
import dynamic from "next/dynamic";

// the engine touches WebGL and window at mount: it is never rendered on the server
const EngineWorld = dynamic(() => import("@/components/EngineWorld").then((m) => m.EngineWorld), { ssr: false });

export default function Page() {
  return <EngineWorld />;
}
