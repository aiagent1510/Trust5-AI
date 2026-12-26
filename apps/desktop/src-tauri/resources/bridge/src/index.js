#!/usr/bin/env node
// TrustFive native messaging bridge (host name: co.uk.trustfive.bridge).
//
// Chrome starts this stdio host when the TrustFive extension calls
// connectNative. Framing is a 4-byte little-endian uint32 byte length followed
// by UTF-8 JSON, in both directions. The bridge reads the shared SQLite vault,
// writes a bridge_connections row, and returns providers to the extension.
// It never writes key values to stdout (except the requested provider reply),
// logs or disk.

import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { openVault as openVaultDefault, getProviders, vaultPaths, vaultFileStatus } from "../../vault/src/index.mjs";
import { HOST_NAME, BRIDGE_VERSION, MAX_MESSAGE_BYTES, resolveAllowedIds, verifyCaller } from "./config.js";
import { bridgeLog } from "./log.mjs";

export function encodeFrame(value) {
  const json = Buffer.from(JSON.stringify(value), "utf8");
  if (json.length > MAX_MESSAGE_BYTES) throw new Error("message_too_large");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  return Buffer.concat([header, json]);
}

export function createFrameReader({ maxBytes = MAX_MESSAGE_BYTES, onMessage, onOversized }) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > maxBytes) {
        buffer = Buffer.alloc(0);
        onOversized?.(length);
        return;
      }
      if (buffer.length < 4 + length) return;
      const raw = buffer.subarray(4, 4 + length).toString("utf8");
      buffer = buffer.subarray(4 + length);
      let message = null;
      try {
        message = JSON.parse(raw);
      } catch {
        onMessage({ __badJson: true });
        continue;
      }
      onMessage(message);
    }
  };
}

function providerForExtension(p) {
  return {
    id: p.provider,
    provider: p.provider,
    name: p.name || p.provider,
    baseUrl: p.baseUrl || "",
    apiStyle: p.provider === "anthropic" ? "anthropic" : "openai",
    model: p.model || "",
    models: Array.isArray(p.models) ? p.models : [],
    apiKey: p.value,
    keyHash: p.key_hash,
    lowConfidence: !!p.low_confidence,
    validatedAt: p.validated_at || null,
  };
}

/** Handle one decoded bridge request. IO is injectable for unit tests. */
export async function handleBridgeMessage(message, {
  extensionId,
  dataDir,
  openVault = openVaultDefault,
  log = bridgeLog,
  env = process.env,
  platform = process.platform,
} = {}) {
  const msg = message && typeof message === "object" && !Array.isArray(message) ? message : {};
  const type = String(msg.type || "").trim();
  if (msg.__badJson) return { type: "error", ok: false, message: "bad_json" };
  if (type === "ping") {
    return { type: "pong", ok: true, service: "trustfive-bridge", host: HOST_NAME, version: BRIDGE_VERSION };
  }
  if (type === "status" || type === "vaultStatus") {
    const paths = vaultPaths({ dataDir, env, platform });
    const status = vaultFileStatus({ dataDir, env, platform });
    return {
      type: "status",
      ok: true,
      service: "trustfive-bridge",
      version: BRIDGE_VERSION,
      vault: { exists: status.exists, keyExists: status.keyExists, providers: 0, dbPath: paths.dbPath },
    };
  }
  if (type === "getProviders") {
    let vault = null;
    try {
      vault = openVault({ dataDir, env, platform });
      const raw = getProviders(vault);
      const providers = raw.map(providerForExtension);
      if (extensionId) vault.recordBridgeConnection(extensionId, new Date().toISOString());
      log(dataDir, "providers_sent", { count: providers.length, extension_id: extensionId || "" });
      // Include both the specification shape (type/data) and the existing
      // extension client shape (ok/providers).
      return { type: "providers", data: providers, ok: true, providers, count: providers.length };
    } finally {
      try { vault?.close(); } catch { /* ignore */ }
    }
  }
  return { type: "error", ok: false, message: "unknown_type" };
}

function writeFrame(stdout, payload) {
  try {
    stdout.write(encodeFrame(payload));
  } catch {
    /* Chrome closed the port */
  }
}

export function startBridge({
  stdin = process.stdin,
  stdout = process.stdout,
  env = process.env,
  argv = process.argv.slice(2),
  exit = (code) => process.exit(code),
} = {}) {
  const allowedIds = resolveAllowedIds(env);
  const caller = verifyCaller({ env, argv, allowedIds });
  if (!caller.ok) {
    // Caller mismatch: exit non-zero without responding.
    exit(3);
    return;
  }
  const dataDir = env.TRUST5_DATA_DIR || undefined;
  let chain = Promise.resolve();
  let exitCode = 0;
  let stopped = false;

  const finish = () => {
    if (stopped) return;
    stopped = true;
    chain.finally(() => exit(exitCode));
  };

  const read = createFrameReader({
    onOversized: () => {
      writeFrame(stdout, { type: "error", ok: false, message: "message_too_large" });
      exitCode = 1;
      try { stdin.destroy(); } catch { /* ignore */ }
      finish();
    },
    onMessage: (message) => {
      chain = chain.then(async () => {
        let reply;
        try {
          reply = await handleBridgeMessage(message, { extensionId: caller.extensionId, dataDir, env });
        } catch (e) {
          const code = e && e.code ? String(e.code) : "bridge_error";
          const messageText = code === "vault_key_unavailable"
            ? "Vault key unavailable — re-scan required"
            : code === "vault_corrupt"
              ? "Vault damaged — reset?"
              : code === "vault_newer_version"
                ? "Vault created by newer version — update TrustFive Agent."
                : "The TrustFive bridge could not read the vault.";
          reply = { type: "error", ok: false, code, message: messageText };
        }
        writeFrame(stdout, reply);
      }).catch(() => {
        writeFrame(stdout, { type: "error", ok: false, message: "bridge_error" });
      });
    },
  });

  stdin.on("data", read);
  stdin.on("end", finish);
  stdin.on("error", finish);
  stdin.resume();
}

const isMain = (() => {
  if (typeof __filename === "string") {
    return !!process.argv[1] && resolve(process.argv[1]) === resolve(__filename);
  }
  try {
    return !!process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    // Bundled as CommonJS without import.meta.url: this file is the entry point.
    return true;
  }
})();
if (isMain) startBridge();
