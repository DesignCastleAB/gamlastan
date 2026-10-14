import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["three", "@gamlastan/protocol"],
  devIndicators: false,
};

export default nextConfig;
