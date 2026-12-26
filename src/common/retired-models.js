// Retired model ids: Google AI Studio stopped serving gemini-2.5-flash to new
// users (HTTP 404 "no longer available to new users"). Trust5 moves saved
// Google cards to the replacement it recommends, and callModel maps the old id
// on the fly so a stale model list cannot break chat. Pure module.

export const GOOGLE_RETIRED_MODEL = "gemini-2.5-flash";
export const GOOGLE_RETIRED_REPLACEMENT = "gemini-3.5-flash-lite";

/** True for a Google AI Studio provider card (not a router or another host). */
export function isGoogleAiStudioProvider(provider) {
  if (!provider || typeof provider !== "object") return false;
  if (provider.catalogId === "google" || provider.presetId === "google") return true;
  const base = String(provider.baseUrl || "").toLowerCase();
  if (base.includes("generativelanguage.googleapis.com")) return true;
  return /google ai studio/i.test(String(provider.name || ""));
}

/** Replacement for a retired model id on a Google card, or "" when not retired. */
export function retiredModelReplacement(model) {
  const clean = String(model || "").trim().replace(/^models\//i, "").toLowerCase();
  return clean === GOOGLE_RETIRED_MODEL ? GOOGLE_RETIRED_REPLACEMENT : "";
}

/** Replacement to send instead of the requested model, or "" when none. */
export function retiredModelFor(provider, model) {
  return isGoogleAiStudioProvider(provider) ? retiredModelReplacement(model) : "";
}

/**
 * Move saved Google AI Studio provider cards, their model lists, the active
 * model and agent profiles from the retired id to the new id. `config` is
 * changed in place and `changed` tells the caller if anything moved.
 */
export function upgradeRetiredProviderModels(config) {
  if (!config || typeof config !== "object") return { config, changed: false };
  let changed = false;
  const providers = Array.isArray(config.providers) ? config.providers : [];
  const googleIds = new Set();
  for (const p of providers) {
    if (!p || typeof p !== "object") continue;
    if (!isGoogleAiStudioProvider(p)) continue;
    googleIds.add(p.id);
    const next = retiredModelReplacement(p.model);
    if (next) {
      p.model = next;
      changed = true;
    }
    if (Array.isArray(p.models)) {
      const mapped = [];
      for (const m of p.models) {
        const value = retiredModelReplacement(m) || m;
        if (!mapped.includes(value)) mapped.push(value);
      }
      if (mapped.length !== p.models.length || mapped.some((m, i) => m !== p.models[i])) {
        p.models = mapped;
        changed = true;
      }
    }
  }
  const active = providers.find((p) => p && p.id === config.activeProviderId);
  if (active && isGoogleAiStudioProvider(active)) {
    const next = retiredModelReplacement(config.activeModel);
    if (next) {
      config.activeModel = next;
      changed = true;
    }
  }
  if (config.agentProfiles && typeof config.agentProfiles === "object") {
    for (const profile of Object.values(config.agentProfiles)) {
      if (!profile || typeof profile !== "object") continue;
      if (!googleIds.has(profile.providerId)) continue;
      const next = retiredModelReplacement(profile.model);
      if (next) {
        profile.model = next;
        changed = true;
      }
    }
  }
  return { config, changed };
}
