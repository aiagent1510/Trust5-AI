// Extension-side native messaging pull for the TrustFive Agent bridge.
// Chrome starts the host co.uk.trustfive.bridge when the extension calls
// connectNative. This helper follows the TrustFive Agent specification:
// one getProviders request, 5 second timeout, and chrome.storage.local key
// tfProviders. A missing bridge rejects with a clear error.

export const BRIDGE_NATIVE_HOST = "co.uk.trustfive.bridge";

export function syncProviders({
  runtime = globalThis.chrome?.runtime,
  storage = globalThis.chrome?.storage?.local,
  timeoutMs = 5000,
} = {}) {
  return new Promise((resolve, reject) => {
    if (!runtime || typeof runtime.connectNative !== "function") {
      reject(new Error("bridge_unavailable"));
      return;
    }
    let port;
    try {
      port = runtime.connectNative(BRIDGE_NATIVE_HOST);
    } catch (e) {
      reject(new Error((e && e.message) || "bridge_disconnected"));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { port.disconnect(); } catch { /* ignore */ }
        reject(new Error("bridge_timeout"));
      }
    }, Math.max(200, Number(timeoutMs) || 5000));

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "providers") {
        settled = true;
        clearTimeout(timer);
        const data = Array.isArray(msg.data) ? msg.data : (Array.isArray(msg.providers) ? msg.providers : []);
        const store = storage && typeof storage.set === "function" ? storage : null;
        if (store) {
          store.set({ tfProviders: data }, () => {
            try { port.disconnect(); } catch { /* ignore */ }
            resolve(data);
          });
        } else {
          try { port.disconnect(); } catch { /* ignore */ }
          resolve(data);
        }
      } else if (msg.type === "error") {
        settled = true;
        clearTimeout(timer);
        try { port.disconnect(); } catch { /* ignore */ }
        reject(new Error(msg.message || "bridge_error"));
      }
    });

    port.onDisconnect.addListener(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(runtime.lastError?.message || "bridge_disconnected"));
      }
    });

    port.postMessage({ type: "getProviders" });
  });
}
