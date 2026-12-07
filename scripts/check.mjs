import { readFile, readdir, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { APP_VERSION } from "../extension/core/catalog.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const extension = path.join(root, "extension");
const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8"));
const packageInfo = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

if (manifest.version !== APP_VERSION || packageInfo.version !== APP_VERSION) {
  throw new Error(`Version mismatch: manifest=${manifest.version}, package=${packageInfo.version}, catalog=${APP_VERSION}`);
}

const referenced = new Set([
  manifest.background.service_worker,
  manifest.options_page,
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap(script => [...(script.js || []), ...(script.css || [])])
]);
for (const relative of referenced) {
  await access(path.join(extension, relative));
}

let count = 0;
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await inspect(full);
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      const result = spawnSync(process.execPath, ["--check", full], { encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr || `Syntax error in ${full}`);
      const source = await readFile(full, "utf8");
      for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*)["'](\.[^"']+)["']/gu)) {
        await access(path.resolve(directory, match[1]));
      }
      count += 1;
    } else if (entry.name.endsWith(".html")) {
      const html = await readFile(full, "utf8");
      for (const match of html.matchAll(/(?:src|href)="([^"]+)"/gu)) {
        if (/^[a-z]+:/iu.test(match[1]) || match[1].startsWith("#") || match[1].startsWith("//")) continue;
        await access(path.resolve(directory, match[1]));
      }
    }
  }
}

await inspect(extension);
await inspect(path.join(root, "tests"));
await inspect(path.join(root, "scripts"));
console.log(`Checked ${count} JavaScript files, manifest assets, import graph, and HTML references (v${APP_VERSION}).`);
