import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";

const sh = process.platform === "win32";
if (!fs.existsSync(".next/BUILD_ID")) {
  const r = spawnSync("pnpm", ["build"], { stdio: "inherit", shell: sh });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const p = spawn("pnpm", ["start", "-p", "3100"], { stdio: "inherit", shell: sh });
p.on("exit", (c) => process.exit(c ?? 0));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => p.kill());
