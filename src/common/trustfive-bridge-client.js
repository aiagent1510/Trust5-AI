// Extension side of the Trust5 native messaging bridge
// (host name: co.uk.trustfive.bridge). The bridge reads and writes the shared
// encrypted vault through the local helper, so the Chrome extension and Trust5
// Desktop see the same providers and keys.
//
// This module is pure apart from the injected runtime, so Node tests can use a
// fake chrome.runtime. It never logs message contents.

export const BRIDGE_NATIVE_HOST = "co.uk.trustfive.bridge";

/**
 * Send one framed request to the native bridge and resolve with its reply.
 * Missing host, disconnect and timeout all resolve to { ok:false, error }.
 */
export function callNativeBridge(message, { runtime = globalThis.chrome?.runtime, timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let port = null;
    let timer = null;
    const finish = (reply) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { port?.disconnect(); } catch { /* already gone */ }
      resolve(reply && typeof reply === "object" ? reply : { ok: false, error: "The Trust5 bridge sent an empty reply." });
    };
    try {
      if (!runtime || typeof runtime.connectNative !== "function") {
        return finish({ ok: false, unavailable: true, error: "Native messaging is not available here." });
      }
      port = runtime.connectNative(BRIDGE_NATIVE_HOST);
      if (!port || typeof port.onMessage?.addListener !== "function" || typeof port.postMessage !== "function") {
        return finish({ ok: false, unavailable: true, error: "The Trust5 bridge is not available." });
      }
      port.onMessage.addListener((msg) => finish(msg));
      port.onDisconnect?.addListener?.(() => {
        void runtime.lastError;
        finish({ ok: false, disconnected: true, error: "The Trust5 bridge is not installed. Run Install-Trust5.cmd once." });
      });
      timer = setTimeout(() => finish({ ok: false, timeout: true, error: "The Trust5 bridge did not answer in time." }), Math.max(500, Number(timeoutMs) || 15000));
      port.postMessage(message);
    } catch {
      finish({ ok: false, unavailable: true, error: "The Trust5 bridge is not installed. Run Install-Trust5.cmd once." });
    }
  });
}

export function getSharedVaultProviders(opts = {}) {
  return callNativeBridge({ type: "getProviders" }, opts);
}

export function saveSharedVaultProvider(provider, opts = {}) {
  return callNativeBridge({ type: "saveProvider", provider }, opts);
}

export function removeSharedVaultProvider(providerId, opts = {}) {
  return callNativeBridge({ type: "removeProvider", providerId }, opts);
}

export function scanWithSharedVault(input, opts = {}) {
  return callNativeBridge({ type: "scan", input, saveToVault: true }, opts);
}

export function getSharedVaultStatus(opts = {}) {
  return callNativeBridge({ type: "status" }, opts);
}

// Run 24/7: the helper writes the switch and keeps a watchdog alive.
export function setHelperRun247(enabled, opts = {}) {
  return callNativeBridge({ type: "setRun247", enabled: enabled === true }, opts);
}

export function getHelperRun247(opts = {}) {
  return callNativeBridge({ type: "getRun247" }, opts);
}

// Durable chat runs on the PC helper. Each one is a framed request through the
// same native bridge; a missing helper resolves to { ok:false }.
export function saveHelperRun(run, opts = {}) {
  return callNativeBridge({ type: "saveRun", run }, opts);
}

export function checkpointHelperRun(runId, step, opts = {}) {
  return callNativeBridge({ type: "runStep", runId, step }, opts);
}

export function finishHelperRun(runId, finish, opts = {}) {
  return callNativeBridge({ type: "finishRun", runId, finish }, opts);
}

export function getResumableHelperRun(opts = {}) {
  return callNativeBridge({ type: "resumableRun" }, opts);
}

export function resumeHelperRun(runId, opts = {}) {
  return callNativeBridge({ type: "resumeRun", runId }, opts);
}

export function listHelperRuns(opts = {}) {
  return callNativeBridge({ type: "listRuns" }, opts);
}
