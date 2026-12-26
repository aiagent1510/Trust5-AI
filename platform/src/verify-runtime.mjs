// Runtime verification: chat, streaming, JSON, function/tool calling and
// vision (only when a vision projector is selected). The model is never shown
// as ready until every required test passes. Uses the OpenAI-compatible API
// exposed by llama-server, so it also works against any compatible server.

function joinUrl(baseUrl, path) {
  return `${String(baseUrl || "").replace(/\/+$/, "")}${path}`;
}

async function postJson(fetchImpl, url, body, { apiKey = "", timeoutMs = 60000 } = {}) {
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

function messageText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map((p) => (typeof p === "string" ? p : p && p.text ? p.text : "")).join("");
  }
  return "";
}

export async function testChat({ baseUrl, model, fetchImpl = globalThis.fetch, apiKey = "" }) {
  const body = await postJson(fetchImpl, joinUrl(baseUrl, "/chat/completions"), {
    model,
    messages: [{ role: "user", content: "Reply with the single word READY." }],
    temperature: 0,
    max_tokens: 16,
  }, { apiKey });
  const text = messageText(body?.choices?.[0]?.message).trim();
  if (!text) throw new Error("The chat reply was empty.");
  return { ok: true, sample: text.slice(0, 40) };
}

export async function testStreaming({ baseUrl, model, fetchImpl = globalThis.fetch, apiKey = "", timeoutMs = 60000 }) {
  const headers = { "content-type": "application/json", accept: "text/event-stream" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetchImpl(joinUrl(baseUrl, "/chat/completions"), {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Count from one to five." }], stream: true, max_tokens: 32, temperature: 0 }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) throw new Error("The streaming response had no body.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let deltas = 0;
  let done = false;
  let text = "";
  const consume = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (data === "[DONE]") { done = true; return; }
    try {
      const parsed = JSON.parse(data);
      const delta = parsed?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) { deltas++; text += delta; }
    } catch { /* ignore keep-alives */ }
  };
  while (!done) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) { consume(line); if (done) break; }
  }
  if (buffer) consume(buffer);
  try { await reader.cancel(); } catch { /* ignore */ }
  if (deltas < 2) throw new Error("The stream did not send incremental chunks.");
  return { ok: true, chunks: deltas, sample: text.slice(0, 60) };
}

export async function testJson({ baseUrl, model, fetchImpl = globalThis.fetch, apiKey = "" }) {
  const body = await postJson(fetchImpl, joinUrl(baseUrl, "/chat/completions"), {
    model,
    messages: [{ role: "user", content: 'Return only valid JSON in this shape: {"status":"ok","count":3}' }],
    temperature: 0,
    max_tokens: 60,
    response_format: { type: "json_object" },
  }, { apiKey });
  const text = messageText(body?.choices?.[0]?.message).trim();
  let parsed;
  try { parsed = JSON.parse(text.replace(/^```json\s*/i, "").replace(/```$/, "")); } catch {
    throw new Error("The reply was not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("The JSON reply was not an object.");
  return { ok: true, parsed: { status: parsed.status ?? null, count: parsed.count ?? null } };
}

export async function testToolCalling({ baseUrl, model, fetchImpl = globalThis.fetch, apiKey = "" }) {
  const tools = [{
    type: "function",
    function: {
      name: "get_weather",
      description: "Get the current weather for a city.",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  }];
  const body = await postJson(fetchImpl, joinUrl(baseUrl, "/chat/completions"), {
    model,
    messages: [{ role: "user", content: "What is the weather in Paris? Use the get_weather tool." }],
    tools,
    tool_choice: "auto",
    temperature: 0,
    max_tokens: 120,
  }, { apiKey });
  const call = body?.choices?.[0]?.message?.tool_calls?.[0];
  if (!call || !call.function?.name) throw new Error("The model did not return a tool call.");
  if (call.function.name !== "get_weather") throw new Error(`Unexpected tool was called: ${call.function.name}.`);
  let args = call.function.arguments;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { throw new Error("The tool call arguments were not valid JSON."); }
  }
  if (!args || typeof args.city !== "string" || !args.city) throw new Error("The tool call did not include the city argument.");
  return { ok: true, tool: call.function.name, args };
}

export async function testVision({ baseUrl, model, fetchImpl = globalThis.fetch, apiKey = "", imageDataUrl = "" }) {
  // 1x1 red PNG. Vision is only checked when the caller selected a projector.
  const tinyPng = imageDataUrl || "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const body = await postJson(fetchImpl, joinUrl(baseUrl, "/chat/completions"), {
    model,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: "What colour is this image? Answer with one word." },
        { type: "image_url", image_url: { url: tinyPng } },
      ],
    }],
    temperature: 0,
    max_tokens: 12,
  }, { apiKey });
  const text = messageText(body?.choices?.[0]?.message).trim();
  if (!text) throw new Error("The vision reply was empty.");
  return { ok: true, sample: text.slice(0, 40) };
}

/**
 * Run the required checks. Returns { ok, ready, tests } and never throws for
 * a failed check, so the wizard can show which test failed and retry.
 */
export async function verifyRuntime({ baseUrl, model, vision = false, fetchImpl = globalThis.fetch, apiKey = "", timeoutMs = 60000 } = {}) {
  if (!baseUrl || !model) throw new Error("verifyRuntime needs a baseUrl and a model.");
  const tests = [
    { id: "chat", title: "Chat test", run: () => testChat({ baseUrl, model, fetchImpl, apiKey }) },
    { id: "streaming", title: "Streaming test", run: () => testStreaming({ baseUrl, model, fetchImpl, apiKey, timeoutMs }) },
    { id: "json", title: "JSON test", run: () => testJson({ baseUrl, model, fetchImpl, apiKey }) },
    { id: "tools", title: "Function/tool-calling test", run: () => testToolCalling({ baseUrl, model, fetchImpl, apiKey }) },
  ];
  if (vision) tests.push({ id: "vision", title: "Vision test", run: () => testVision({ baseUrl, model, fetchImpl, apiKey }) });
  const results = [];
  for (const t of tests) {
    const started = Date.now();
    try {
      const out = await t.run();
      results.push({ id: t.id, title: t.title, ok: true, ms: Date.now() - started, detail: out });
    } catch (e) {
      results.push({ id: t.id, title: t.title, ok: false, ms: Date.now() - started, error: String(e.message || e).slice(0, 240) });
    }
  }
  return { ok: results.every((r) => r.ok), ready: results.every((r) => r.ok), tests: results, visionRequired: vision, checkedAt: new Date().toISOString() };
}
