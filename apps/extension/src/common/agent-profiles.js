// Per-agent model profiles: send different kinds of work to different
// configured providers and models. A profile is only active when its provider
// still exists in the config and its model is one of that provider's models
// (the provider's chosen model or one fetched from it). Anything else falls
// back to the active provider — a profile can never point at a provider the
// user has not set up.

export const AGENT_PROFILE_DEFS = [
  {
    id: "coding",
    name: "Coding",
    note: "Main agent steps: plans, tools and page work.",
  },
  {
    id: "research",
    name: "Research",
    note: "Delegated research sub-agents that search the web.",
  },
  {
    id: "vision",
    name: "Vision",
    note: "Agent turns once a screenshot is in the chat.",
  },
];

export function defaultAgentProfiles() {
  return {
    coding: { providerId: "", model: "" },
    research: { providerId: "", model: "" },
    vision: { providerId: "", model: "" },
  };
}

// Tolerant shape for old configs, half-written configs and imports.
export function normalizeAgentProfiles(raw) {
  const out = defaultAgentProfiles();
  if (!raw || typeof raw !== "object") return out;
  for (const { id } of AGENT_PROFILE_DEFS) {
    const p = raw[id];
    if (p && typeof p === "object") {
      out[id] = {
        providerId: typeof p.providerId === "string" ? p.providerId : "",
        model: typeof p.model === "string" ? p.model.trim() : "",
      };
    }
  }
  return out;
}

// Models a provider is configured for: its selected model plus any fetched
// model list, deduped and in order. The UI's profile model list uses this, so
// the user can only pick models that belong to that provider.
export function selectableModels(provider) {
  const out = [];
  if (!provider) return out;
  for (const m of [provider.model, ...(Array.isArray(provider.models) ? provider.models : [])]) {
    const v = typeof m === "string" ? m.trim() : "";
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// Resolve a profile to { id, name, provider, model } or null when unset or no
// longer valid against the configured providers.
export function resolveAgentProfile(config, profileId) {
  const def = AGENT_PROFILE_DEFS.find((d) => d.id === profileId);
  if (!def) return null;
  const profiles = normalizeAgentProfiles(config?.agentProfiles);
  const p = profiles[profileId];
  if (!p.providerId || !p.model) return null;
  const provider = (Array.isArray(config?.providers) ? config.providers : []).find(
    (x) => x && x.id === p.providerId,
  );
  if (!provider) return null;
  if (!selectableModels(provider).includes(p.model)) return null;
  return { id: def.id, name: def.name, provider, model: p.model };
}
