// Shared test fixtures: a tiny ZIP writer (stored entries) and an
// OpenAI-compatible fake llama-server used by runtime and verification tests.

import { createServer } from "node:http";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a valid ZIP buffer with stored (uncompressed) entries. */
export function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, contentRaw] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(contentRaw) ? contentRaw : Buffer.from(String(contentRaw), "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, end]);
}

/** Write a fake llama-server executable that serves the OpenAI-compatible API. */
export function writeFakeLlamaServer(dir, { failChat = false, failTools = false, oneChunk = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const script = `#!/usr/bin/env node
import { createServer } from "node:http";
const args = process.argv.slice(2);
const get = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : fallback; };
const port = Number(get("--port", "47801"));
const model = String(get("--alias", "trust5-local"));
const server = createServer(async (req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ status: "ok" })); return; }
  if (url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: model, object: "model" }] })); return; }
  if (url === "/v1/chat/completions" && req.method === "POST") {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw || "{}");
    const messages = body.messages || [];
    const user = messages.filter((m) => m.role === "user").pop();
    const userText = typeof user?.content === "string" ? user.content : Array.isArray(user?.content) ? (user.content.find((p) => p.type === "text") || {}).text || "" : "";
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunks = ${JSON.stringify(oneChunk ? ["Hello"] : ["Hello", " from", " Trust5", " local"])};
      for (const c of chunks) {
        res.write("data: " + JSON.stringify({ choices: [{ delta: { content: c } }] }) + "\\n\\n");
        await new Promise((r) => setTimeout(r, 5));
      }
      res.write("data: [DONE]\\n\\n");
      res.end();
      return;
    }
    if (body.tools && body.tools.length) {
      res.writeHead(200, { "content-type": "application/json" });
      const call = ${failTools ? "null" : JSON.stringify({ id: "call_1", type: "function", function: { name: "get_weather", arguments: JSON.stringify({ city: "Paris" }) } })};
      res.end(JSON.stringify({ choices: [{ message: call ? { role: "assistant", content: null, tool_calls: [call] } : { role: "assistant", content: "No tool." } }] }));
      return;
    }
    if (body.response_format && body.response_format.type === "json_object") {
      res.writeHead(200, { "content-type": "application/json" });
      const content = userText.includes("valid JSON") ? JSON.stringify({ status: "ok", count: 3 }) : "not json";
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
      return;
    }
    if (Array.isArray(user?.content)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "red" } }] }));
      return;
    }
    if (${failChat ? "true" : "false"}) { res.writeHead(500); res.end("chat failed"); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "READY" } }] }));
    return;
  }
  res.writeHead(404); res.end("not found");
});
server.listen(port, "127.0.0.1", () => console.log("fake llama-server on " + port));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
  const scriptPath = join(dir, "fake-llama-server.mjs");
  writeFileSync(scriptPath, script);
  const bin = join(dir, "llama-server");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`);
  chmodSync(bin, 0o755);
  return { bin, scriptPath };
}

export function fakeZipWithServer(scriptPath, exeName = "llama-server") {
  const wrapper = `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`;
  return buildZip({ [exeName]: wrapper });
}

export { writeFileSync };
