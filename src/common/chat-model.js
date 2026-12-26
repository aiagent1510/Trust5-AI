// Choose a chat model from the model ids a provider lists. A key scan can see
// text-to-speech, image, audio or embedding models first. Those answer the
// models endpoint but fail a chat request, so never pick them as the default.
// Pure helpers with no dependencies, shared by the extension and the service.

const NON_CHAT_RE = /(?:^|[/_.:-])(?:tts|text-to-speech|speech|audio|transcribe|transcription|whisper|realtime|embedding|embeddings|embed|moderation|rerank|dall-?e|imagen|image|stable-diffusion|sdxl|flux|veo|video|sora|music|lyria|nano-banana|bark|voice)(?:$|[/_.:-])/i;

/** True when the model id looks like a model that can answer a text chat. */
export function isChatModel(id) {
  const s = String(id || "").trim();
  if (!s) return false;
  if (!NON_CHAT_RE.test(s)) return true;
  return false;
}

/** Keep only model ids that can answer a text chat. */
export function chatModels(models) {
  return (Array.isArray(models) ? models : []).map((m) => String(m || "").trim()).filter((m) => m && isChatModel(m));
}

function modelScore(id) {
  const s = String(id || "").toLowerCase();
  let n = 0;
  const ver = s.match(/(?:gemini|gpt|claude|llama|qwen|deepseek|glm|mistral)[-_]?(\d+(?:\.\d+)?)/);
  if (ver) n += Math.min(20, Number(ver[1]) * 2);
  if (/gemini/.test(s) && /flash/.test(s)) n += 40;
  if (/gemini/.test(s) && /pro/.test(s)) n += 20;
  if (/flash|mini|haiku|small|lite|air|instant/.test(s)) n += 15;
  if (/gpt-4o|gpt-4\.1|gpt-5|claude|llama|qwen|deepseek|mistral|grok|gemma/.test(s)) n += 10;
  if (/latest/.test(s)) n += 8;
  if (/preview|experimental|exp\b/.test(s)) n -= 6;
  if (!isChatModel(s)) n -= 100;
  return n;
}

/**
 * Pick the best chat model id. `fallback` is the provider's catalog default:
 * it wins when it can do chat. Otherwise choose the highest-scoring chat model
 * from the list, keeping the provider's order for ties. Returns "" if none.
 */
export function pickChatModel(models, fallback = "") {
  const fb = String(fallback || "").trim();
  if (fb && isChatModel(fb)) return fb;
  const list = chatModels(models);
  if (!list.length) return "";
  return list
    .map((id, i) => ({ id, i, s: modelScore(id) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)[0].id;
}
