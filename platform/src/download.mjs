// Resumable, checksum-verified file download. Zero npm dependencies.
// Partial data stays in `<dest>.part` until the size and SHA-256 match, so a
// crash, pause, dropped connection or full disk never leaves a file that looks
// complete. Failures are SetupErrors with a code, hint and retryable flag.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  SetupError, checkDiskSpace, classifyFailure, diskSpaceError, isDiskFullError, isLockError,
  isNetworkError, networkDropError, offlineError, retryFileOp, slowDownloadError,
} from "./recovery.mjs";

function isLoopback(url) {
  const h = new URL(url).hostname;
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

export function assertDownloadUrl(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { throw new Error("The download URL is not valid."); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(u))) {
    throw new Error("Downloads must use https (http is allowed only for localhost).");
  }
  return u.toString();
}

export async function sha256File(path, { signal } = {}) {
  const hash = createHash("sha256");
  await pipeline(
    createReadStream(path, { highWaterMark: 1024 * 1024 }),
    new Transform({
      transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk); },
    }),
    new Writable({ write(_c, _e, cb) { cb(); } }),
    { signal },
  );
  return hash.digest("hex");
}

function cleanSha(value) {
  const s = String(value || "").trim().toLowerCase().replace(/^sha256:/, "");
  return /^[a-f0-9]{64}$/.test(s) ? s : "";
}

function freeBytesAt(dir, statfsImpl) {
  try {
    const st = statfsImpl(dir);
    const avail = Number(st?.bavail ?? st?.bfree ?? 0);
    const block = Number(st?.bsize ?? 0);
    return avail > 0 && block > 0 ? avail * block : 0;
  } catch { return 0; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Download `url` to `dest` and verify its SHA-256 (required).
 * Options: fetchImpl, signal (AbortSignal for pause/cancel), onProgress,
 * expectedSize, resume (default true), stallTimeoutMs (no data for this long
 * means "stuck"; click Retry resumes), diskCheck, statfsImpl, diskMarginBytes.
 */
export async function downloadVerified({
  url,
  dest,
  sha256,
  expectedSize = 0,
  fetchImpl = globalThis.fetch,
  signal,
  onProgress = () => {},
  resume = true,
  maxBytes = 12 * 1024 ** 3,
  token = "",
  stallTimeoutMs = 90000,
  diskCheck = true,
  diskMarginBytes = 0,
  statfsImpl = statfsSync,
} = {}) {
  const want = cleanSha(sha256);
  if (!want) throw new Error("A SHA-256 checksum is required before download.");
  if (!dest) throw new Error("A destination file is required.");
  const safeUrl = assertDownloadUrl(url);
  const part = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });

  const verify = async (path) => {
    const actual = await sha256File(path);
    if (actual !== want) {
      throw new Error(`Checksum check failed. Expected ${want.slice(0, 12)}..., got ${actual.slice(0, 12)}.... The file was not installed.`);
    }
  };

  if (existsSync(dest)) {
    const size = statSync(dest).size;
    if (expectedSize && size !== expectedSize) {
      rmSync(dest, { force: true });
    } else {
      try {
        await verify(dest);
        onProgress({ phase: "done", receivedBytes: size, totalBytes: expectedSize || size });
        return { ok: true, path: dest, resumed: false, alreadyComplete: true, bytes: size, sha256: want };
      } catch {
        rmSync(dest, { force: true });
      }
    }
  }

  let start = 0;
  if (resume && existsSync(part)) {
    start = statSync(part).size;
    if (expectedSize && start > expectedSize) {
      rmSync(part, { force: true });
      start = 0;
    }
  }
  if (expectedSize && start === expectedSize) {
    await verify(part);
    await retryFileOp(() => renameSync(part, dest), { what: "the downloaded model file", keptPartial: true });
    return { ok: true, path: dest, resumed: true, alreadyComplete: false, bytes: start, sha256: want };
  }

  // Low disk space: stop before writing anything. A kept .part lowers the need.
  if (diskCheck && expectedSize > 0) {
    const free = freeBytesAt(dirname(dest), statfsImpl);
    if (free > 0) {
      const remaining = Math.max(0, expectedSize - start);
      try {
        checkDiskSpace({ neededBytes: remaining, freeBytes: free, marginBytes: diskMarginBytes, keptPartial: start > 0, where: "model download" });
      } catch (e) {
        if (e instanceof SetupError) e.details = { ...e.details, neededBytes: expectedSize + diskMarginBytes, freeBytes: free };
        throw e;
      }
    }
  }

  const headers = { "user-agent": "Trust5-Installer" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (start > 0) headers.Range = `bytes=${start}-`;
  onProgress({ phase: "connecting", receivedBytes: start, totalBytes: expectedSize || 0 });

  // Stall watchdog: a slow or hung connection is aborted with a clear error.
  const local = new AbortController();
  let stalled = false;
  let stallTimer = null;
  const onOuterAbort = () => { try { local.abort(); } catch { /* ignore */ } };
  if (signal) {
    if (signal.aborted) return { ok: false, paused: true, path: part, bytes: existsSync(part) ? statSync(part).size : start };
    signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const armStall = () => {
    if (!(stallTimeoutMs > 0)) return;
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => { stalled = true; try { local.abort(); } catch { /* ignore */ } }, stallTimeoutMs);
    if (typeof stallTimer.unref === "function") stallTimer.unref();
  };
  const clearStall = () => { if (stallTimer) clearTimeout(stallTimer); stallTimer = null; };

  let res;
  try {
    armStall();
    res = await fetchImpl(safeUrl, { headers, signal: local.signal, redirect: "follow" });
  } catch (e) {
    clearStall();
    if (signal?.aborted) return { ok: false, paused: true, path: part, bytes: existsSync(part) ? statSync(part).size : start };
    if (stalled) throw slowDownloadError({ receivedBytes: start, totalBytes: expectedSize || 0, waitedMs: stallTimeoutMs });
    if (isNetworkError(e)) {
      if (/getaddrinfo|name resolution|enotfound|eai_again|network is unreachable|no such host/i.test(`${e.code || ""} ${e.message || ""} ${e.cause?.code || ""} ${e.cause?.message || ""}`) || e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" || e.cause?.code === "ENOTFOUND" || e.cause?.code === "EAI_AGAIN") {
        throw offlineError({ keptPartial: start > 0, model: true });
      }
      throw networkDropError(e, { keptPartial: start > 0, receivedBytes: start, totalBytes: expectedSize || 0 });
    }
    const known = classifyFailure(e, { keptPartial: start > 0, offline: true });
    if (known) throw known;
    throw new Error(`Download could not start: ${e.message || e}`);
  }
  if (res.status === 416 && start > 0) {
    clearStall();
    await verify(part);
    await retryFileOp(() => renameSync(part, dest), { what: "the downloaded model file", keptPartial: true });
    return { ok: true, path: dest, resumed: true, alreadyComplete: false, bytes: start, sha256: want };
  }
  let append = false;
  if (res.status === 206 && start > 0) {
    append = true;
  } else if (res.status === 200) {
    start = 0; // server ignored Range: restart from zero
    rmSync(part, { force: true });
  } else if (res.status === 416) {
    clearStall();
    rmSync(part, { force: true });
    return downloadVerified({ url, dest, sha256, expectedSize, fetchImpl, signal, onProgress, resume: false, maxBytes, token, stallTimeoutMs, diskCheck: false, diskMarginBytes, statfsImpl });
  } else if (res.status === 401 || res.status === 403) {
    clearStall();
    throw new SetupError("download_refused", `Hugging Face refused the download (HTTP ${res.status}).`, {
      hint: "Check that the model page allows your account. For a gated model, add a read-only Hugging Face token in the wizard or Local AI panel, then click Retry.",
      retryable: true,
      details: { keptPartial: start > 0, status: res.status },
    });
  } else if (res.status === 429 || res.status >= 500) {
    clearStall();
    throw new SetupError("server_busy", `The download server is busy (HTTP ${res.status}).`, {
      hint: "Wait a moment and click Retry. Trust5 keeps your partial download and resumes from where it stopped.",
      retryable: true,
      details: { keptPartial: start > 0, status: res.status },
    });
  } else if (res.status === 404) {
    clearStall();
    throw new SetupError("model_missing", "The model file was not found on the server (HTTP 404).", {
      hint: "Pick another model or file in the Local AI panel, then click Retry.",
      retryable: false,
      details: { keptPartial: false, status: res.status },
    });
  } else {
    clearStall();
    throw new SetupError("download_failed", `Download failed with HTTP ${res.status}.`, {
      hint: "Click Retry. If it keeps failing, try another network or choose another model.",
      retryable: true,
      details: { keptPartial: start > 0, status: res.status },
    });
  }
  if (!res.body) { clearStall(); if (signal) signal.removeEventListener("abort", onOuterAbort); throw new Error("Download response had no body."); }
  const total = Number(res.headers?.get?.("content-length") || 0) + (append ? start : 0) || expectedSize || 0;
  if (total > maxBytes) { clearStall(); if (signal) signal.removeEventListener("abort", onOuterAbort); throw new Error("The download is larger than the allowed size."); }

  const hash = createHash("sha256");
  if (append && existsSync(part)) {
    await new Promise((resolve, reject) => {
      const rs = createReadStream(part, { highWaterMark: 1024 * 1024 });
      rs.on("data", (c) => hash.update(c));
      rs.on("end", resolve);
      rs.on("error", reject);
    });
  }
  let received = start;
  let lastReport = 0;
  const out = createWriteStream(part, { flags: append ? "a" : "w" });
  try {
    const source = res.body instanceof Readable ? res.body : Readable.fromWeb(res.body);
    armStall();
    await pipeline(
      source,
      new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > maxBytes) {
            cb(new Error("The download is larger than the allowed size."));
            return;
          }
          hash.update(chunk);
          armStall();
          const now = Date.now();
          if (now - lastReport >= 200) {
            lastReport = now;
            onProgress({ phase: "downloading", receivedBytes: received, totalBytes: total });
          }
          cb(null, chunk);
        },
      }),
      out,
      { signal: local.signal },
    );
  } catch (e) {
    clearStall();
    try { out.destroy(); } catch { /* ignore */ }
    if (signal?.aborted) {
      return { ok: false, paused: true, path: part, bytes: existsSync(part) ? statSync(part).size : received };
    }
    if (stalled) throw slowDownloadError({ receivedBytes: existsSync(part) ? statSync(part).size : received, totalBytes: total || expectedSize || 0, waitedMs: stallTimeoutMs });
    if (isDiskFullError(e)) {
      throw diskSpaceError({ neededBytes: total || expectedSize || received, freeBytes: 0, keptPartial: true, where: "model download" });
    }
    if (isLockError(e)) throw classifyFailure(e, { what: "the partial download file", keptPartial: true });
    if (isNetworkError(e)) throw networkDropError(e, { keptPartial: true, receivedBytes: existsSync(part) ? statSync(part).size : received, totalBytes: total || expectedSize || 0 });
    const known = classifyFailure(e, { keptPartial: true });
    if (known) throw known;
    throw new SetupError("download_interrupted", "The download stopped before it finished.", {
      hint: "Click Retry. The partial file is kept and the download resumes from where it stopped.",
      retryable: true,
      details: { keptPartial: true, receivedBytes: received, totalBytes: total || expectedSize || 0, cause: String(e?.message || e) },
    });
  } finally {
    clearStall();
    if (signal) signal.removeEventListener?.("abort", onOuterAbort);
  }
  onProgress({ phase: "verifying", receivedBytes: received, totalBytes: total || received });
  const actual = hash.digest("hex");
  if (actual !== want) {
    rmSync(part, { force: true });
    throw new Error(`Checksum check failed. Expected ${want.slice(0, 12)}..., got ${actual.slice(0, 12)}.... The file was not installed.`);
  }
  if (expectedSize && received !== expectedSize) {
    rmSync(part, { force: true });
    throw new Error(`Download size check failed. Expected ${expectedSize} bytes, got ${received}.`);
  }
  // Antivirus can hold the new file for a moment; retry the rename with a clear hint.
  await retryFileOp(() => renameSync(part, dest), { attempts: 5, baseDelayMs: 200, sleep, what: "the downloaded model file", keptPartial: true });
  onProgress({ phase: "done", receivedBytes: received, totalBytes: received });
  return { ok: true, path: dest, resumed: start > 0, alreadyComplete: false, bytes: received, sha256: want };
}
