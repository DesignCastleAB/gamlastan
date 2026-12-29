"use client";
import dynamic from "next/dynamic";
import { useGame } from "@/store/game";
import { Landing } from "@/components/Landing";
import { CityLoading } from "@/components/CityLoading";

// the engine touches WebGL and window at mount: it is never rendered on the server
const EngineWorld = dynamic(() => import("@/components/EngineWorld").then((m) => m.EngineWorld), { ssr: false, loading: CityLoading });

export default function Page() {
  const phase = useGame((s) => s.phase);
  if (phase === "landing") return <Landing />;
  return <EngineWorld />;
}
