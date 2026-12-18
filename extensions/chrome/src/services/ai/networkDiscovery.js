/**
 * Trust5 network device detection - discover local model servers on the LAN.
 *
 * SAFETY / SCOPE:
 *   - Loopback (localhost / 127.0.0.1) is always probed.
 *   - LAN scanning is OPT-IN and bounded (a single /24, short timeouts) and only
 *     runs when the caller explicitly asks for it. It never sends credentials.
 *   - Only well-known local model-server ports and harmless read-only model
 *     listing endpoints are probed. No write or destructive requests.
 */

const KNOWN_SERVICES = [
    { id: "ollama", name: "Ollama", port: 11434, health: "/api/tags", kind: "ollama" },
    { id: "lmstudio", name: "LM Studio", port: 1234, health: "/v1/models", kind: "openai" },
    { id: "llamacpp", name: "llama.cpp", port: 8080, health: "/v1/models", kind: "openai" },
    { id: "koboldcpp", name: "KoboldCPP", port: 5001, health: "/v1/models", kind: "openai" },
    { id: "textgen", name: "text-generation-webui", port: 5000, health: "/v1/models", kind: "openai" },
    { id: "open-webui", name: "Open WebUI", port: 3000, health: "/health", kind: "webui" },
];

const DEFAULT_TIMEOUT_MS = 1200;

async function probeHost(host, services = KNOWN_SERVICES, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const found = [];
    await Promise.all(services.map(async (svc) => {
        const url = "http://" + host + ":" + svc.port + svc.health;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
            clearTimeout(timer);
            if (response && response.ok) {
                let models = null;
                try {
                    const data = await response.json();
                    if (Array.isArray(data.models)) models = data.models.map((m) => m.name || m.id).filter(Boolean);
                    else if (Array.isArray(data.data)) models = data.data.map((m) => m.id).filter(Boolean);
                } catch (_) { /* non-JSON but reachable */ }
                found.push({ host, port: svc.port, serviceId: svc.id, name: svc.name, kind: svc.kind, baseUrl: "http://" + host + ":" + svc.port, models });
            }
        } catch (_) { /* not reachable / not a model server */ }
    }));
    return found;
}

/**
 * Discover model servers on loopback plus (optionally, explicitly) a /24 LAN.
 * @param {Object} opts
 * @param {boolean} [opts.includeLan] - scan the local /24 (opt-in)
 * @param {string} [opts.lanIp] - e.g. "192.168.1" (defaults to trying to infer)
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<Array<{host,port,name,kind,baseUrl,models}>>}
 */
export async function discoverModels({ includeLan = false, lanIp = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const hosts = ["localhost", "127.0.0.1"];
    if (includeLan) {
        const base = lanIp || guessLocalLanIp();
        if (base) {
            // Bounded /24 scan. This is the only place LAN hosts are touched.
            for (let i = 1; i <= 254; i += 1) hosts.push(base + "." + i);
        }
    }
    const results = [];
    // Probe in batches to keep response time bounded.
    const batchSize = 32;
    for (let i = 0; i < hosts.length; i += batchSize) {
        const batch = hosts.slice(i, i + batchSize);
        const found = await probeHostBatch(batch, timeoutMs);
        results.push(...found);
    }
    // De-duplicate by host:port
    const seen = new Set();
    return results.filter((r) => {
        const key = r.host + ":" + r.port;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function probeHostBatch(hosts, timeoutMs) {
    const all = [];
    await Promise.all(hosts.map(async (host) => {
        const found = await probeHost(host, KNOWN_SERVICES, timeoutMs);
        all.push(...found);
    }));
    return all;
}

function guessLocalLanIp() {
    try {
        // Best-effort: read the default route / local addresses if a helper exposes them.
        if (typeof chrome !== "undefined" && chrome.network && chrome.network.localNetwork) {
            // Not universally available; return null and rely on explicit lanIp.
        }
    } catch (_) { /* ignore */ }
    if (typeof process !== "undefined" && process.env && process.env.TRUST5_LAN_IP) return process.env.TRUST5_LAN_IP;
    return null; // caller must supply lanIp to scan a specific /24
}

export { KNOWN_SERVICES, probeHost };
export default discoverModels;