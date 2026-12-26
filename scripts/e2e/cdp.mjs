// Tiny Chrome DevTools Protocol driver for Linux E2E checks (no npm deps).
// Node 24 has a global WebSocket; Chrome runs headless with our extension loaded.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ chromeBin, extDir }) {
  const profile = mkdtempSync(join(tmpdir(), "t5-e2e-"));
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--mute-audio",
    "--remote-allow-origins=*",
    `--user-data-dir=${profile}`,
    `--disable-extensions-except=${resolve(extDir)}`,
    `--load-extension=${resolve(extDir)}`,
    "--remote-debugging-port=0",
    "about:blank",
  ];
  const child = spawn(chromeBin, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr = (stderr + String(d)).slice(-20_000);
  });
  const portFile = join(profile, "DevToolsActivePort");
  let port = 0;
  for (let i = 0; i < 200; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Chrome exited early (code ${child.exitCode}): ${stderr.slice(-1200)}`);
    }
    if (existsSync(portFile)) {
      const first = readFileSync(portFile, "utf8").split("\n")[0];
      port = Number(first);
      if (port) break;
    }
    await sleep(100);
  }
  if (!port) {
    try { child.kill("SIGKILL"); } catch {}
    throw new Error(`Chrome did not open a debug port: ${stderr.slice(-1200)}`);
  }
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) break;
    } catch {
      // retry
    }
    await sleep(100);
  }
  return {
    port,
    profile,
    stderr: () => stderr.slice(-2000),
    async close() {
      try { child.kill("SIGTERM"); } catch {}
      await sleep(400);
      try { child.kill("SIGKILL"); } catch {}
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
    },
  };
}

export class Page {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.errors = [];
    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result || {});
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        this.errors.push(d?.exception?.description || d?.text || "page exception");
      }
    });
  }

  static async open(port, url) {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
    if (!res.ok) throw new Error(`Could not open a tab (${res.status}): ${url}`);
    const target = await res.json();
    if (!target.webSocketDebuggerUrl) throw new Error("Chrome did not return a page socket");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("Could not connect to the page socket")), { once: true });
    });
    const page = new Page(ws);
    page.targetId = target.id;
    page.wsPort = port;
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    return page;
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 20_000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description || d.text || "Page evaluation failed");
    }
    return r.result?.value;
  }

  async waitFor(expression, { timeout = 20_000, label = expression } = {}) {
    const started = Date.now();
    let last;
    while (Date.now() - started < timeout) {
      try {
        const value = await this.eval(expression);
        if (value) return value;
        last = value;
      } catch (e) {
        last = e.message;
      }
      await sleep(100);
    }
    const errs = this.errors.slice(-3).join(" | ");
    throw new Error(`Timed out waiting for ${label}. Last: ${JSON.stringify(last)}${errs ? `. Page errors: ${errs}` : ""}`);
  }

  async close() {
    try { await fetch(`http://127.0.0.1:${this.wsPort}/json/close/${this.targetId}`); } catch {}
    try { this.ws.close(); } catch {}
  }
}
