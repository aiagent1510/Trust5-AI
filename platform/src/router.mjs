// Model routing: choose the model that is actually used for inference and
// fall back safely. A stream that already produced text is never retried.

const LOCAL_KINDS = new Set(["local"]);

export function providerReady(provider) {
  if (!provider || !provider.enabled) return false;
  if (!provider.models || !provider.models.length) return false;
  if (provider.health && provider.health.status === "unhealthy") return false;
  const keyNeeded = provider.kind !== "local" && provider.kind !== "cloud-free" && provider.credentialStatus !== "not-required";
  if (keyNeeded && provider.credentialStatus !== "saved" && provider.credentialStatus !== "inline") return false;
  return true;
}

/**
 * Route a request to an ordered list of candidates. The first candidate is
 * the selected model when it is usable and meets the request.
 */
export function routeCandidates({ registry, request = {} } = {}) {
  const providers = Array.isArray(registry) ? registry : registry?.listProviders?.() || [];
  const selected = Array.isArray(registry) ? {} : registry?.selected?.() || {};
  const needsTools = !!request.needsTools;
  const needsVision = !!request.needsVision;
  const prefer = request.prefer || "any"; // any | local | cloud
  const costs = request.costs || {}; // providerId -> cost per 1M tokens (optional)

  const scored = [];
  for (const p of providers) {
    if (!p.enabled) continue;
    const isLocal = !!p.local || LOCAL_KINDS.has(p.kind);
    if (prefer === "local" && !isLocal) continue;
    if (prefer === "cloud" && isLocal) continue;
    const healthy = !p.health || p.health.status !== "unhealthy";
    const keyOk = p.kind === "local" || p.kind === "cloud-free" || p.credentialStatus === "not-required" || p.credentialStatus === "saved" || p.credentialStatus === "inline";
    if (!keyOk) continue;
    for (const m of p.models || []) {
      const caps = { ...(p.capabilities || {}), ...(m.capabilities || {}) };
      if (needsTools && !caps.tools) continue;
      if (needsVision && !caps.vision) continue;
      if (request.modelId && !isLocal && m.id !== request.modelId) continue;
      const latency = Number.isFinite(p.health?.latencyMs) ? p.health.latencyMs : 5000;
      const cost = Number(costs[p.id]);
      const score =
        (healthy ? 0 : 100000) +
        (p.health?.status === "healthy" ? 0 : 500) +
        (prefer === "any" ? (isLocal ? 0 : 50) : 0) +
        latency / 10 +
        (Number.isFinite(cost) ? cost * 10 : 0) +
        (p.id === selected.providerId && m.id === selected.modelId && !request.modelId ? -1000 : 0) +
        (p.id === selected.providerId && !request.modelId ? -100 : 0);
      scored.push({ providerId: p.id, providerName: p.name, modelId: m.id, modelName: m.name, local: isLocal, baseUrl: p.baseUrl, apiStyle: p.apiStyle || "openai", score, latencyMs: latency, healthy, capabilities: caps });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.providerId.localeCompare(b.providerId) || a.modelId.localeCompare(b.modelId));
  return scored;
}

export function chooseRoute(options) {
  const list = routeCandidates(options);
  return list[0] || null;
}

/**
 * Run a streaming chat request with fallback. `send(candidate, { onDelta })`
 * must resolve to { text, streamed, usage? }. Fallback happens only when no
 * text has been sent to the user yet.
 */
export async function chatWithFallback({ registry, request = {}, send, onDelta = () => {}, costs } = {}) {
  const candidates = routeCandidates({ registry, request, costs });
  if (!candidates.length) {
    const err = new Error("No enabled provider and model can handle this request. Add an API key or start the local model.");
    err.code = "no_route";
    throw err;
  }
  const errors = [];
  for (const candidate of candidates) {
    let emitted = false;
    try {
      const result = await send(candidate, {
        onDelta: (text) => {
          if (!text) return;
          emitted = true;
          onDelta(text, candidate);
        },
      });
      return { ...result, candidate, fallbacks: errors };
    } catch (e) {
      errors.push({ providerId: candidate.providerId, modelId: candidate.modelId, error: String(e.message || e) });
      if (emitted) {
        const err = new Error(`The response stopped after it started: ${e.message || e}. Trust5 did not retry the partial answer.`);
        err.code = "partial_stream";
        err.partial = true;
        err.fallbacks = errors;
        throw err;
      }
    }
  }
  const err = new Error("All providers failed. Last error: " + (errors[errors.length - 1]?.error || "unknown"));
  err.code = "all_failed";
  err.fallbacks = errors;
  throw err;
}
