import type { NextConfig } from "next";

const config: NextConfig = {
  // standalone tracing needs symlinks (EPERM on Windows without dev mode), so only the Docker build enables it.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  serverExternalPackages: ["@node-rs/argon2", "postgres", "pg-boss"],
  poweredByHeader: false,
};

export default config;
