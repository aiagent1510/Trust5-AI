#!/usr/bin/env node
// Copy the Node packages and brand files into apps/desktop/src-tauri so Tauri
// can bundle them. Layout keeps scanner/src, vault/src and bridge/src as
// siblings under resources/, so the relative imports resolve at runtime.

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const resources = join(root, "apps", "desktop", "src-tauri", "resources");

function copyPackage(name, extras = []) {
  const src = join(root, "packages", name);
  const dest = join(resources, name);
  if (!existsSync(src)) throw new Error(`Missing package: packages/${name}`);
  mkdirSync(dest, { recursive: true });
  rmSync(join(dest, "src"), { recursive: true, force: true });
  cpSync(join(src, "src"), join(dest, "src"), { recursive: true });
  cpSync(join(src, "package.json"), join(dest, "package.json"));
  for (const extra of extras) {
    const from = join(src, extra);
    if (existsSync(from)) {
      const to = join(dest, extra);
      rmSync(to, { recursive: true, force: true });
      cpSync(from, to, { recursive: true });
    }
  }
}

copyPackage("vault");
copyPackage("scanner", ["fixtures"]);
copyPackage("bridge", ["trustfive-bridge.json.template"]);

// Brand files: keep root brand as the source, refresh apps/desktop/brand for
// tauri.conf.json relative paths.
const brandSrc = join(root, "brand");
const brandDest = join(root, "apps", "desktop", "brand");
mkdirSync(brandDest, { recursive: true });
for (const name of ["icon.ico", "installer-header.bmp", "tokens.css"]) {
  cpSync(join(brandSrc, name), join(brandDest, name));
}

console.log("[prepare-resources] OK: scanner, vault, bridge and brand copied.");
