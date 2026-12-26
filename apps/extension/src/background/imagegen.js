// Image generation against the active provider's OpenAI-compatible
// /images/generations endpoint. Only offered when the user switched it on and
// the active provider speaks the OpenAI wire format (OpenAI direct; most
// aggregators don't proxy images). The generated image is shown to the user in
// the chat; the model only gets a text confirmation.

export const IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792"];
export const IMAGE_TIMEOUT_MS = 180_000;
const PROMPT_MAX = 1000;

export function clampPrompt(p) {
  return String(p || "").trim().slice(0, PROMPT_MAX);
}

export function clampSize(size) {
  return IMAGE_SIZES.includes(String(size || "")) ? String(size) : "1024x1024";
}

// Pure: the request for fetch(). Mirrors buildSearchRequest in websearch.js.
export function buildImageRequest({ baseUrl, apiKey, model, prompt, size }) {
  return {
    url: String(baseUrl || "").replace(/\/+$/, "") + "/images/generations",
    method: "POST",
    headers: {
      Authorization: "Bearer " + (apiKey || ""),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ model: String(model || ""), prompt: clampPrompt(prompt), n: 1, size: clampSize(size) }),
  };
}

// The response normalizer: providers return either a data URL-ready base64
// payload (b64_json, gpt-image-1) or a temporary URL (dall-e-3 style).
// Pure so the tests can pin both shapes.
export function parseImageResponse(json) {
  const first = Array.isArray(json?.data) ? json.data[0] : null;
  if (!first) return null;
  if (typeof first.b64_json === "string" && first.b64_json) {
    const b64 = first.b64_json.replace(/\s+/g, "");
    return { dataUrl: "data:image/png;base64," + b64 };
  }
  if (typeof first.url === "string" && /^https?:\/\//i.test(first.url)) {
    return { url: first.url };
  }
  return null;
}

export async function generateImage(opts, signal) {
  const req = buildImageRequest(opts);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), IMAGE_TIMEOUT_MS);
  const onAbort = () => ac.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await fetch(req.url, { ...req, signal: ac.signal });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      const hint = res.status === 401 || res.status === 403 ? " — check the provider key in Settings" : "";
      return { ok: false, error: `Image generation failed (HTTP ${res.status})${hint}. ${String(detail).slice(0, 200)}` };
    }
    const json = await res.json();
    const image = parseImageResponse(json);
    if (!image) return { ok: false, error: "The image endpoint replied without image data." };
    return { ok: true, ...image };
  } catch (e) {
    if (signal?.aborted) return { ok: false, error: "Image generation aborted." };
    const timedOut = e?.name === "AbortError";
    return { ok: false, error: timedOut ? "Image generation timed out after 180 seconds." : "Image generation failed: " + String(e?.message || e) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
