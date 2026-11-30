import type { NextConfig } from "next";

const config: NextConfig = {
  // Bank statements are uploaded through a server action and can be a few megabytes.
  experimental: { serverActions: { bodySizeLimit: "6mb" } },
};

export default config;
