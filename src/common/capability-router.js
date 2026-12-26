// Capability-aware routing: guess what kind of work a message needs and pick
// the best configured model for it. Pure logic, no browser APIs.

export const CAPABILITIES = ["fast-dom", "deep-reasoning", "vision-screen", "coding", "creative", "general"];

// Tie-break order: the more specialised job wins when two score the same.
const KEYWORDS = [
  ["coding", ["code", "function", "regex", "debug", "javascript", "python", "css", "html", "sql", "bug", "refactor", "script", "typescript", "compile"]],
  ["deep-reasoning", ["plan", "research", "compare", "analyse", "analyze", "strategy", "why", "prove", "investigate", "step by step", "deep", "reason", "trade-off", "tradeoff"]],
  ["creative", ["write", "poem", "story", "slogan", "email", "draft", "rewrite", "caption", "marketing", "blog", "tagline", "headline"]],
  ["fast-dom", ["click", "fill", "open", "tab", "scroll", "page", "summarise", "summarize", "extract", "find on page", "form", "button", "field"]],
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordScore(text, keyword) {
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(keyword)}([^a-z0-9]|$)`, "i");
  return re.test(text) ? 1 : 0;
}

export function classifyTask(text, { sentImage = false } = {}) {
  if (sentImage) return "vision-screen";
  const s = String(text == null ? "" : text).toLowerCase();
  if (!s.trim()) return "general";
  let best = "general";
  let bestScore = 0;
  for (const [capability, words] of KEYWORDS) {
    let score = 0;
    for (const w of words) score += keywordScore(s, w);
    if (score > bestScore) {
      best = capability;
      bestScore = score;
    }
  }
  return best;
}

export function profileForCapability(capability) {
  if (capability === "coding") return "coding";
  if (capability === "deep-reasoning") return "research";
  if (capability === "vision-screen") return "vision";
  return null;
}

function configured(provider) {
  return !!(provider && provider.id && provider.baseUrl && provider.model);
}

// Order the providers to try for a capability. The matching profile comes
// first, then the active provider, then other configured providers. Items are
// { provider, model, reason }. Inputs are never changed.
export function orderProvidersForCapability(capability, providers, options = {}) {
  const { activeId = null, profiles = null, activeModel = null } = options || {};
  const list = Array.isArray(providers) ? providers.filter(Boolean) : [];
  const byId = new Map();
  for (const p of list) if (p.id && !byId.has(p.id)) byId.set(p.id, p);
  const out = [];
  const seen = new Set();
  const add = (provider, model, reason) => {
    const m = typeof model === "string" ? model.trim() : "";
    if (!provider || !m) return;
    const key = `${provider.id}\u0000${m}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ provider, model: m, reason });
  };

  const profileId = profileForCapability(capability);
  if (profileId && profiles && typeof profiles === "object") {
    const p = profiles[profileId];
    if (p && p.providerId && p.model) {
      const provider = byId.get(p.providerId);
      if (configured(provider)) add(provider, p.model, `profile:${profileId}`);
    }
  }
  if (activeId) {
    const provider = byId.get(activeId);
    if (configured(provider)) add(provider, activeModel || provider.model, "active");
  }
  for (const provider of list) {
    if (configured(provider)) add(provider, provider.model, "configured");
  }
  return out;
}

export function chooseRoute({ capability, providers, profiles, activeProviderId, activeModel } = {}) {
  const routes = orderProvidersForCapability(capability, providers, {
    activeId: activeProviderId,
    profiles,
    activeModel,
  });
  return routes[0] || null;
}
