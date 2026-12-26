// Shared recovery helpers for setup and local AI failures. Every failure gets
// a stable code, a clear message, a useful hint and a retryable flag, so the
// wizard can show what happened and what to do next. Partial downloads are
// kept whenever a retry can resume them.

const GB = 1024 ** 3;
export const DISK_MARGIN_BYTES = 512 * 1024 * 1024;

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} bytes`;
}

export class SetupError extends Error {
  constructor(code, message, { hint = "", retryable = true, details = {} } = {}) {
    super(message);
    this.name = "SetupError";
    this.code = code;
    this.hint = hint;
    this.retryable = retryable !== false;
    this.details = details || {};
  }
}

export function errorToPayload(error) {
  if (error instanceof SetupError) {
    return { code: error.code, message: error.message, hint: error.hint, retryable: error.retryable, keptPartial: !!error.details?.keptPartial };
  }
  return { code: "unknown", message: String(error?.message || error || "Unknown error."), hint: "", retryable: true, keptPartial: false };
}

/** Collect error codes and messages from an error and its cause chain. */
function chain(error) {
  const parts = [];
  let cur = error;
  for (let i = 0; i < 6 && cur; i++) {
    parts.push({ code: String(cur.code || "").toUpperCase(), message: String(cur.message || cur), name: String(cur.name || "") });
    cur = cur.cause;
  }
  return parts;
}

function hasCode(error, codess) {
  return chain(error).some((p) => codess.includes(p.code));
}

function textOf(error) {
  return chain(error).map((p) => p.message).join(" | ").toLowerCase();
}

export function isDiskFullError(error) {
  if (hasCode(error, ["ENOSPC", "EDQUOT"])) return true;
  return /no space left on device|not enough space on the disk|disk quota exceeded|disk is full/.test(textOf(error));
}

export function isLowMemoryError(error) {
  if (hasCode(error, ["ENOMEM"])) return true;
  return /out of memory|cannot allocate memory|failed to allocate|unable to allocate|bad_alloc|insufficient memory|not enough memory/.test(textOf(error));
}

export function isLockError(error) {
  if (hasCode(error, ["EBUSY", "EPERM", "EACCES", "ETXTBSY", "ESHARINGVIOLATION"])) return true;
  return /resource busy|being used by another process|sharing violation|access is denied|operation not permitted|permission denied|cannot access the file|locked by another|another program/.test(textOf(error));
}

export function isNetworkError(error) {
  if (hasCode(error, ["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "ERR_SOCKET_CLOSED"])) return true;
  return /fetch failed|network error|socket hang up|getaddrinfo|econnreset|etimedout|internet connection|offline|temporary failure in name resolution|connection reset/.test(textOf(error));
}

function isOfflineCause(error) {
  if (hasCode(error, ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ENETDOWN", "EHOSTUNREACH"])) return true;
  return /getaddrinfo|name resolution|offline|network is unreachable|no such host/.test(textOf(error));
}

export function offlineError({ keptPartial = true, model = false } = {}) {
  return new SetupError("offline", "Trust5 could not reach the internet.", {
    hint: model
      ? "Reconnect to the internet and click Retry. Trust5 keeps your partial download and continues from where it stopped. You can also choose Cloud mode to finish setup without the local model."
      : "Reconnect to the internet and click Retry. Your setup progress is saved.",
    retryable: true,
    details: { offline: true, keptPartial },
  });
}

export function networkDropError(cause, { keptPartial = true, receivedBytes = 0, totalBytes = 0 } = {}) {
  const at = totalBytes ? ` (${formatBytes(receivedBytes)} of ${formatBytes(totalBytes)})` : "";
  return new SetupError("network_dropped", `The download stopped before it finished${at}.`, {
    hint: "Check your connection and click Retry. The partial file is kept and the download resumes from where it stopped.",
    retryable: true,
    details: { keptPartial, receivedBytes, totalBytes, cause: String(cause?.message || cause || "") },
  });
}

export function slowDownloadError({ receivedBytes = 0, totalBytes = 0, waitedMs = 0 } = {}) {
  return new SetupError("slow_download", "The download is not making progress.", {
    hint: "The connection is very slow or stuck. Click Retry to resume from the saved part. If it keeps stalling, try another network or choose a smaller model.",
    retryable: true,
    details: { keptPartial: true, receivedBytes, totalBytes, waitedMs },
  });
}

export function diskSpaceError({ neededBytes = 0, freeBytes = 0, keptPartial = true, marginBytes = 0, where = "model" } = {}) {
  const need = Number(neededBytes) + Number(marginBytes);
  return new SetupError("disk_full", `There is not enough free disk space for the ${where}. It needs about ${formatBytes(need)} and only ${formatBytes(freeBytes)} is free.`, {
    hint: `Free at least ${formatBytes(Math.max(0, need - freeBytes))} on this drive, then click Retry.${keptPartial ? " Any partial download is kept." : ""} You can also choose a smaller model or Cloud mode.`,
    retryable: true,
    details: { neededBytes: need, freeBytes, keptPartial, where },
  });
}

export function memoryError({ neededBytes = 0, ramBytes = 0, modelName = "This model", keptPartial = true } = {}) {
  return new SetupError("low_memory", `${modelName} needs about ${formatBytes(neededBytes)} of memory, but this PC has ${formatBytes(ramBytes)} of RAM.`, {
    hint: "Close other apps and click Retry. You can also pick a smaller model or choose Cloud mode. Trust5 keeps your setup progress.",
    retryable: true,
    details: { neededBytes, ramBytes, keptPartial },
  });
}

export function fileLockError(what = "a Trust5 file", cause = null, { keptPartial = false } = {}) {
  return new SetupError("file_locked", `Another program is using ${what}, so Trust5 could not change it.`, {
    hint: "This is usually antivirus or a file scanner. Wait a few seconds, then click Retry. If it keeps happening, add Trust5 to your antivirus allow list.",
    retryable: true,
    details: { keptPartial, cause: String(cause?.message || cause || "") },
  });
}

/** Turn any error into a clear SetupError. A SetupError passes through unchanged. */
export function classifyFailure(error, context = {}) {
  if (error instanceof SetupError) return error;
  const keptPartial = context.keptPartial !== false;
  if (isDiskFullError(error)) {
    return new SetupError("disk_full", "The disk is full, so Trust5 could not save the file.", {
      hint: `Free some disk space and click Retry.${keptPartial ? " The partial file is kept." : ""}`,
      retryable: true,
      details: { keptPartial, cause: String(error?.message || error) },
    });
  }
  if (isLowMemoryError(error)) {
    return new SetupError("low_memory", "This PC is low on memory, so the local AI could not start.", {
      hint: "Close other apps and click Retry. You can also pick a smaller model or choose Cloud mode.",
      retryable: true,
      details: { keptPartial: false, cause: String(error?.message || error) },
    });
  }
  if (isLockError(error)) {
    return fileLockError(context.what || "a Trust5 file", error, { keptPartial });
  }
  if (isOfflineCause(error) || (context.offline && isNetworkError(error))) {
    return offlineError({ keptPartial });
  }
  if (isNetworkError(error)) {
    return networkDropError(error, { keptPartial });
  }
  return null;
}

/** Check free disk space before a large write. Throws SetupError disk_full. */
export function checkDiskSpace({ neededBytes = 0, freeBytes = 0, marginBytes = 0, keptPartial = true, where = "download" } = {}) {
  if (!(Number(freeBytes) > 0)) return; // unknown free space: do not block
  const need = Number(neededBytes) + Number(marginBytes);
  if (need > 0 && Number(freeBytes) < need) throw diskSpaceError({ neededBytes, freeBytes, marginBytes, keptPartial, where });
}

/** Memory needed to load and run a model (weights, buffers and OS headroom). */
export function modelMemoryNeed(model) {
  const bytes = Number(model?.sizeBytes) || 0;
  const explicit = Number(model?.hardware?.minRamBytes) || 0;
  const need = Math.max(explicit, bytes + 2.5 * GB);
  return { need, bytes };
}

/** Fail early with a clear message when the PC does not have enough RAM. */
export function checkMemoryForModel({ model, hardware = {}, mode = "local" } = {}) {
  if (mode !== "local" || !model) return { ok: true };
  const ram = Number(hardware.ramBytes) || 0;
  const vram = Number(hardware.gpu?.vramBytes) || 0;
  const { need, bytes } = modelMemoryNeed(model);
  if (ram > 0 && ram < need && vram < bytes + GB) {
    throw memoryError({ neededBytes: need, ramBytes: ram, modelName: model.name || "This model" });
  }
  return { ok: true, needRamBytes: need };
}

/** Quick internet check before a step that needs GitHub or Hugging Face. */
export async function preflightNetwork({ fetchImpl = globalThis.fetch, url = "https://huggingface.co", timeoutMs = 5000, signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs);
  const onAbort = () => { try { ctrl.abort(); } catch { /* ignore */ } };
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetchImpl(url, { method: "HEAD", cache: "no-store", signal: ctrl.signal });
    return { ok: true, offline: false, status: Number(res?.status) || 0 };
  } catch (e) {
    if (signal?.aborted) return { ok: false, offline: false, aborted: true, error: offlineError({ keptPartial: true }) };
    return { ok: false, offline: true, error: offlineError({ keptPartial: true }) };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener?.("abort", onAbort);
  }
}

/** Retry a file operation that can fail briefly when antivirus holds a file. */
export async function retryFileOp(fn, { attempts = 4, baseDelayMs = 150, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), what = "a Trust5 file", keptPartial = false } = {}) {
  let last;
  for (let i = 0; i < Math.max(1, attempts); i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e;
      if (!isLockError(e)) throw e;
      if (i < attempts - 1) await sleep(baseDelayMs * (i + 1));
    }
  }
  throw fileLockError(what, last, { keptPartial });
}

/**
 * Read llama-server output and turn known crash patterns into clear recovery
 * errors. Returns null when the log does not match a known pattern.
 */
export function classifyRuntimeFailure(logText = "") {
  const text = String(logText || "").toLowerCase();
  if (!text) return null;
  if (/failed to allocate|out of memory|cannot allocate memory|bad_alloc|insufficient memory|not enough memory|std::bad_alloc/.test(text)) {
    return new SetupError("low_memory", "The local AI ran out of memory while it loaded the model.", {
      hint: "Close other apps and click Retry. You can also pick a smaller model or choose Cloud mode. Trust5 keeps your setup progress.",
      retryable: true,
      details: { keptPartial: false },
    });
  }
  if (/being used by another process|sharing violation|access is denied|cannot access the file|permission denied|operation not permitted/.test(text)) {
    return fileLockError("the llama-server program file");
  }
  return null;
}
