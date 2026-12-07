import { mkdir, rm, cp } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { APP_VERSION } from "../extension/core/catalog.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const distDir = path.join(root, "dist");
const stageDir = path.join(distDir, `FeedSieve-v${APP_VERSION}`);
const zipPath = path.join(distDir, `FeedSieve-v${APP_VERSION}.zip`);

await mkdir(distDir, { recursive: true });
await rm(stageDir, { recursive: true, force: true });
await rm(zipPath, { force: true });

await cp(path.join(root, "extension"), path.join(stageDir, "extension"), { recursive: true });
await cp(path.join(root, "README.md"), path.join(stageDir, "README.md"));
await cp(path.join(root, "LICENSE"), path.join(stageDir, "LICENSE"));

if (process.platform === "win32") {
  const res = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path "${stageDir}\\*" -DestinationPath "${zipPath}" -Force`
    ],
    { encoding: "utf8" }
  );
  if (res.status !== 0) throw new Error(res.stderr || "Failed to create zip archive.");
} else {
  const res = spawnSync("zip", ["-rq", zipPath, "."], { cwd: stageDir, encoding: "utf8" });
  if (res.status !== 0) throw new Error(res.stderr || "Failed to create zip archive.");
}

await rm(stageDir, { recursive: true, force: true });
console.log(`Packed release archive: ${zipPath}`);
