// Central Trust5 provider and model registry. The desktop app, the update
// centre and the Chrome extension bridge all read this one file, so the
// selected model is the model that is actually used for inference.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:47801/v1";
const LOCAL_ID = "trust5-local";

function emptyRegistry() {
  return { schemaVersion: 1, providers: [], selected: { providerId: "", modelId: "", mode: "auto" }, updatedAt: null };
}

function normalizeCapabilities(c = {}) {
  return {
    streaming: c.streaming !== false,
    tools: !!c.tools,
    vision: !!c.vision,
    json: c.json !== false,
  };
}

// Overlay only the capability flags that were explicitly supplied.
function overlayCapabilities(base = {}, input = {}) {
  const out = { ...base };
  const src = { ...(input.top || {}), ...(input.caps || {}) };
  for (const key of ["streaming", "tools", "vision", "json"]) {
    if (src[key] !== undefined) out[key] = key === "streaming" || key === "json" ? src[key] !== false : !!src[key];
  }
  out.streaming = out.streaming !== false;
  out.json = out.json !== false;
  out.tools = !!out.tools;
  out.vision = !!out.vision;
  return out;
}

/**
 * createRegistry({ filePath, fetchModels })
 * fetchModels(provider, apiKey) -> [{ id, contextSize?, tools?, vision? }]
 */
export function createRegistry({ filePath, fetchModels = null } = {}) {
  let data = readRegistry(filePath);

  function save() {
    if (!filePath) return;
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
    data.updatedAt = new Date().toISOString();
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, filePath);
  }

  const api = {
    filePath,
    snapshot() {
      return JSON.parse(JSON.stringify(data));
    },
    listProviders() {
      return data.providers.map((p) => ({ ...p, credentialRef: p.credentialRef || "", models: p.models.map((m) => ({ ...m })) }));
    },
    getProvider(id) {
      return data.providers.find((p) => p.id === id) || null;
    },
    // Deduplicate by provider id, or by base URL for custom endpoints.
    upsertProvider(input) {
      if (!input || !input.name) throw new Error("A provider needs a name.");
      const baseUrl = String(input.baseUrl || "").trim().replace(/\/+$/, "");
      if (!baseUrl && input.kind !== "cloud-free") throw new Error("A provider needs an endpoint URL.");
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new Error("The provider endpoint must be an http(s) URL.");
      const id = String(input.id || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "-") || `provider-${randomUUID().slice(0, 8)}`;
      const existing = data.providers.find((p) => p.id === id || (baseUrl && p.baseUrl === baseUrl));
      const now = new Date().toISOString();
      const next = {
        id: existing ? existing.id : id,
        name: String(input.name).trim(),
        kind: input.kind || "cloud",
        endpoint: baseUrl,
        baseUrl,
        apiStyle: input.apiStyle || "openai",
        credentialRef: input.credentialRef !== undefined ? String(input.credentialRef || "") : existing?.credentialRef || "",
        credentialStatus: input.credentialStatus || existing?.credentialStatus || "none",
        enabled: input.enabled !== undefined ? !!input.enabled : existing ? existing.enabled : true,
        local: !!input.local || (existing?.local ?? false),
        health: existing?.health || { status: "unknown", checkedAt: null, latencyMs: null, error: "" },
        capabilities: normalizeCapabilities({ ...(existing?.capabilities || {}), ...(input.capabilities || {}) }),
        models: mergeModels(existing?.models || [], input.models || [], normalizeCapabilities({ ...(existing?.capabilities || {}), ...(input.capabilities || {}) })),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastTestedAt: existing?.lastTestedAt || null,
        notes: String(input.notes || existing?.notes || ""),
      };
      if (existing) data.providers[data.providers.indexOf(existing)] = next;
      else data.providers.push(next);
      save();
      return next;
    },
    removeProvider(id) {
      const i = data.providers.findIndex((p) => p.id === id);
      if (i < 0) return false;
      if (data.selected.providerId === id) data.selected = { providerId: "", modelId: "", mode: "auto" };
      data.providers.splice(i, 1);
      save();
      return true;
    },
    addModel(providerId, model) {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) throw new Error("Provider not found.");
      if (!model || !model.id) throw new Error("A model needs an id.");
      const idx = p.models.findIndex((m) => m.id === model.id);
      const existingModel = p.models.find((m) => m.id === model.id);
      const next = {
        id: String(model.id),
        name: String(model.name || model.id),
        contextSize: Number(model.contextSize) || 0,
        capabilities: overlayCapabilities(existingModel?.capabilities || p.capabilities || {}, { top: model, caps: model.capabilities || {} }),
        local: !!p.local,
        source: model.source || "manual",
        addedAt: existingModel?.addedAt || new Date().toISOString(),
      };
      if (idx >= 0) p.models[idx] = { ...p.models[idx], ...next };
      else p.models.push(next);
      p.updatedAt = new Date().toISOString();
      save();
      return next;
    },
    removeModel(providerId, modelId) {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) return false;
      const before = p.models.length;
      p.models = p.models.filter((m) => m.id !== modelId);
      if (p.models.length !== before) {
        if (data.selected.providerId === providerId && data.selected.modelId === modelId) {
          data.selected.modelId = "";
        }
        save();
        return true;
      }
      return false;
    },
    setHealth(providerId, health) {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) return null;
      const now = new Date().toISOString();
      p.health = {
        status: health.status || "unknown",
        checkedAt: now,
        latencyMs: Number.isFinite(health.latencyMs) ? Math.round(health.latencyMs) : null,
        error: health.error ? String(health.error).slice(0, 200) : "",
      };
      if (health.status === "healthy" || health.status === "unhealthy") p.lastTestedAt = now;
      p.updatedAt = now;
      save();
      return p.health;
    },
    setCredential(providerId, { ref = "", status = "saved" }) {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) return null;
      p.credentialRef = ref || p.id;
      p.credentialStatus = status;
      p.updatedAt = new Date().toISOString();
      save();
      return p;
    },
    setEnabled(providerId, enabled) {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) return null;
      p.enabled = !!enabled;
      p.updatedAt = new Date().toISOString();
      save();
      return p;
    },
    select(providerId, modelId, mode = "manual") {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) throw new Error("Provider not found.");
      if (!p.models.some((m) => m.id === modelId)) throw new Error("Model is not in the registry for this provider.");
      data.selected = { providerId, modelId, mode, updatedAt: new Date().toISOString() };
      save();
      return { ...data.selected };
    },
    selected() {
      return { ...data.selected };
    },
    ensureLocalProvider({ baseUrl = DEFAULT_LOCAL_BASE_URL, models = [] } = {}) {
      return api.upsertProvider({
        id: LOCAL_ID,
        name: "Trust5 Local AI (llama.cpp)",
        kind: "local",
        baseUrl,
        local: true,
        credentialRef: "",
        credentialStatus: "not-required",
        capabilities: { streaming: true, tools: true, vision: true, json: true },
        models,
      });
    },
    async refreshModels(providerId, apiKey = "") {
      const p = data.providers.find((x) => x.id === providerId);
      if (!p) throw new Error("Provider not found.");
      if (!fetchModels) throw new Error("Model discovery is not configured.");
      const found = await fetchModels(p, apiKey);
      for (const m of found || []) api.addModel(providerId, m);
      return found || [];
    },
  };
  return api;
}

function mergeModels(existing, incoming, providerCaps = {}) {
  const byId = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) {
    if (!m || !m.id) continue;
    const prev = byId.get(String(m.id)) || {};
    const base = prev.id ? prev.capabilities || providerCaps : providerCaps;
    byId.set(String(m.id), {
      id: String(m.id),
      name: String(m.name || m.id),
      contextSize: Number(m.contextSize ?? prev.contextSize) || 0,
      capabilities: overlayCapabilities(base, { top: m, caps: m.capabilities || {} }),
      local: m.local ?? prev.local ?? false,
      source: m.source || prev.source || "manual",
      addedAt: prev.addedAt || new Date().toISOString(),
    });
  }
  return [...byId.values()];
}

function readRegistry(filePath) {
  if (!filePath || !existsSync(filePath)) return emptyRegistry();
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!parsed || !Array.isArray(parsed.providers)) return emptyRegistry();
    return {
      schemaVersion: 1,
      providers: parsed.providers,
      selected: parsed.selected && typeof parsed.selected === "object" ? parsed.selected : { providerId: "", modelId: "", mode: "auto" },
      updatedAt: parsed.updatedAt || null,
    };
  } catch {
    return emptyRegistry();
  }
}
