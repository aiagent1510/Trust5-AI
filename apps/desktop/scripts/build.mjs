// Build the plain HTML frontend into apps/desktop/dist. No bundler and no
// runtime npm dependencies: copy src, copy brand tokens, done.

import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(new URL(".", import.meta.url)));
const appDir = resolve(here, "..");
const rootDir = resolve(appDir, "..", "..");
const srcDir = resolve(appDir, "src");
const distDir = resolve(appDir, "dist");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });
cpSync(srcDir, distDir, { recursive: true });
cpSync(resolve(rootDir, "brand", "tokens.css"), resolve(distDir, "tokens.css"));
process.stdout.write("Built TrustFive Agent frontend dist.\n");
