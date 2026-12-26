// Tiny static dev server for the plain HTML frontend. Listens on localhost:1420
// (the devUrl in tauri.conf.json) and serves src/ plus the shared brand tokens.

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(new URL(".", import.meta.url)));
const appDir = resolve(here, "..");
const srcDir = join(appDir, "src");
const brandDir = resolve(appDir, "..", "..", "brand");
const port = Number(process.env.TRUST5_DEV_PORT || 1420);
const host = process.env.TRUST5_DEV_HOST || "0.0.0.0";
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

const server = createServer((req, res) => {
  const path = new URL(req.url || "/", "http://localhost").pathname;
  let file;
  if (path === "/tokens.css") file = join(brandDir, "tokens.css");
  else file = join(srcDir, path === "/" ? "index.html" : path.replace(/^\/+/, ""));
  if (!file.startsWith(srcDir) && !file.startsWith(brandDir)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  if (!existsSync(file)) {
    res.writeHead(404);
    return res.end("Not found");
  }
  res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
});

server.listen(port, host, () => {
  process.stdout.write(`TrustFive Agent dev server: http://localhost:${port}\n`);
});
