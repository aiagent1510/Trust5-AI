// Dual-mode AI: run on your own free keys (free), on a Trust5 Managed plan
// (managed), or use Managed first and fall over to free providers (hybrid).
// Pure logic so the worker, options page, side panel and Node tests share it.

export const AI_MODES = ["free", "managed", "hybrid"];

export const DEFAULT_AI_MODE = {
  mode: "free",
  // "" means "use the signed-in Trust5 Cloud server address + /v1/ai".
  managedBaseUrl: "",
  managedModel: "trust5-auto",
  autoFallback: true,
};

const FALLBACK_CLOUD_BASE = "http://127.0.0.1:47810";

function trimSlash(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function normalizeAiMode(value) {
  const raw = value && typeof value === "object" ? value : {};
  const mode = typeof raw.mode === "string" ? raw.mode.trim().toLowerCase() : "";
  return {
    mode: AI_MODES.includes(mode) ? mode : "free",
    managedBaseUrl: trimSlash(raw.managedBaseUrl),
    managedModel: (typeof raw.managedModel === "string" ? raw.managedModel.trim() : "") || DEFAULT_AI_MODE.managedModel,
    autoFallback: raw.autoFallback !== false,
  };
}

// Where the managed provider sends requests. The saved override wins; with no
// override it points at the signed-in Trust5 Cloud server.
export function managedBaseUrlFor(cloudSession, aiMode) {
  const mode = normalizeAiMode(aiMode);
  if (mode.managedBaseUrl) return mode.managedBaseUrl;
  const cloudBase = trimSlash(cloudSession && cloudSession.baseUrl) || FALLBACK_CLOUD_BASE;
  return `${cloudBase}/v1/ai`;
}

// Build the OpenAI-compatible provider that talks to the Trust5 Managed
// gateway. The cloud session token is the provider key. Returns null when the
// user is not signed in.
export function managedProviderFromSession(cloudSession, aiMode) {
  const token = cloudSession && typeof cloudSession.token === "string" ? cloudSession.token.trim() : "";
  const cloudBase = cloudSession && typeof cloudSession.baseUrl === "string" ? cloudSession.baseUrl.trim() : "";
  if (!token || !cloudBase) return null;
  const mode = normalizeAiMode(aiMode);
  return {
    id: "trust5-managed",
    name: "Trust5 Managed AI",
    type: "openai",
    baseUrl: managedBaseUrlFor(cloudSession, mode),
    apiKey: token,
    model: mode.managedModel || DEFAULT_AI_MODE.managedModel,
    managed: true,
  };
}

export function describeAiMode(aiMode, cloudSession) {
  const mode = normalizeAiMode(aiMode).mode;
  const signedIn = !!(cloudSession && cloudSession.token);
  if (mode === "managed") {
    return {
      mode,
      label: "Trust5 Managed",
      detail: "Uses your Trust5 Cloud plan. No API keys to manage.",
      ready: signedIn,
    };
  }
  if (mode === "hybrid") {
    return {
      mode,
      label: "Hybrid",
      detail: "Uses Trust5 Managed first, then falls back to your free providers.",
      ready: signedIn,
    };
  }
  return {
    mode: "free",
    label: "Free mode",
    detail: "Uses your own free keys or a keyless provider. Costs nothing.",
    ready: true,
  };
}

export function isManagedProvider(provider) {
  return !!(provider && (provider.id === "trust5-managed" || provider.managed === true));
}
