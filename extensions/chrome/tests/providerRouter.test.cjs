const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");
const { classifyFailoverError } = require("../src/services/ai/providerUtils.cjs");

const defaults = {
    provider: "ollama", model: "local-model", embeddingModel: "nomic-embed-text",
    ollamaBaseUrl: "http://localhost:11434", openaiBaseUrl: "https://api.openai.com/v1",
    openaiModel: "gpt-default", zaiBaseUrl: "https://api.z.ai/api/paas/v4", zaiModel: "glm-4.5", anthropicModel: "claude-default", geminiModel: "gemini-default",
    temperature: 0.4, maxTokens: 128, systemPrompt: "system",
};
function loadRouter(values = {}, keys = {}, mcpMock = {}) {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/ai/providerRouter.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "providerRouter.generated.cjs"), module);
    mod.filename = path.join(__dirname, "providerRouter.generated.cjs");
    mod.paths = module.paths;
    mod.require = (id) => {
        if (id === "../storage/storageManager") return { getValue: async (category, key) => category === "preferences" ? (values[key] ?? defaults[key]) : category === "user-data" ? values[key] : keys[key] };
        if (id === "../storage/enums") return { StorageCategoryEnum: { Preferences: "preferences", ApiKeys: "keys", UserData: "user-data" } };
        if (id === "../work/mcpClient") return { listMcpTools: mcpMock.listMcpTools || (async () => ({ tools: [] })), callMcpTool: mcpMock.callMcpTool || (async () => ({})) };
        if (id === "./providerUtils.cjs") return require("../src/services/ai/providerUtils.cjs");
        if (id === "./openAiResponses.cjs") return require("../src/services/ai/openAiResponses.cjs");
        if (id === "./providerCapabilities.cjs") return require("../src/services/ai/providerCapabilities.cjs");
        if (id === "./modelIntelligence.cjs") return require("../src/services/ai/modelIntelligence.cjs");
        if (id === "./modelProfiles.cjs") return require("../src/services/ai/modelProfiles.cjs");
        if (id === "./imagePayloads.cjs") return require("../src/services/ai/imagePayloads.cjs");
        if (id === "./openAiResponses.cjs") return require("../src/services/ai/openAiResponses.cjs");
        if (id === "./providerCapabilities.cjs") return require("../src/services/ai/providerCapabilities.cjs");
        return require(id);
    };
    mod._compile(compiled, mod.filename);
    return mod.exports;
}
function jsonResponse(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }

for (const [provider, keys, values, expectedModel, expectedUrl] of [
    ["ollama", {}, {}, "local-model", "http://localhost:11434/api/chat"],
    ["openai", { openai: "key" }, {}, "gpt-default", "https://api.openai.com/v1/chat/completions"],
    ["openai-compatible", { openai_compatible: "compat-key" }, { openaiBaseUrl: "http://localhost:8080/v1", openaiModel: "compat-model" }, "compat-model", "http://localhost:8080/v1/chat/completions"],
    ["zai", { zai: "zai-key" }, {}, "glm-4.5", "https://api.z.ai/api/paas/v4/chat/completions"],
    ["gemini", { gemini: "gem-key" }, {}, "gemini-default", "https://generativelanguage.googleapis.com/"],
    ["anthropic", { anthropic: "anth-key" }, {}, "claude-default", "https://api.anthropic.com/v1/messages"],
]) {
    test(`router selects ${provider} model and endpoint`, async () => {
        const router = loadRouter({ provider, ...values }, keys);
        const previousFetch = global.fetch;
        let request;
        global.fetch = async (url, options) => { request = { url: String(url), headers: options.headers, body: JSON.parse(options.body) }; return jsonResponse(provider === "ollama" ? { message: { content: "ok" } } : provider === "openai" || provider === "openai-compatible" || provider === "zai" ? { choices: [{ message: { content: "ok" } }] } : provider === "anthropic" ? { content: [{ type: "text", text: "ok" }] } : { candidates: [{ content: { parts: [{ text: "ok" }] } }] }); };
        try {
            assert.equal(await router.chatCompletion([{ role: "user", content: "hello" }]), "ok");
            assert.equal(request.url.startsWith(expectedUrl), true);
            if (provider === "gemini") {
                assert.match(request.url, /models\/gemini-default:generateContent/);
                assert.equal(request.headers["x-goog-api-key"], "gem-key");
                assert.equal(request.url.includes("gem-key"), false);
            } else assert.equal(request.body.model, expectedModel);
        } finally { global.fetch = previousFetch; }
    });
}

test("OpenAI Responses profile routes non-streaming requests to /responses and extracts text", async () => {
    const original = global.fetch;
    let request;
    const profile = { id: "responses-profile", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    global.fetch = async (url, options) => { request = { url: String(url), body: JSON.parse(options.body) }; return jsonResponse({ output_text: "Responses answer" }); };
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id }, { modelProfiles: [profile], openai: "test-key" });
        assert.equal(await router.chatCompletion([{ role: "user", content: "hello" }]), "Responses answer");
        assert.equal(request.url, "https://api.openai.com/v1/responses");
        assert.equal(request.body.model, "gpt-responses-test");
        assert.equal(request.body.input[0].role, "user");
        assert.equal(request.body.stream, false);
    } finally { global.fetch = original; }
});

test("OpenAI Responses profile streams output_text delta events", async () => {
    const original = global.fetch;
    let request;
    const profile = { id: "responses-stream-profile", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    global.fetch = async (url, options) => {
        request = { url: String(url), body: JSON.parse(options.body) };
        return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello"}\n\nevent: response.completed\ndata: {"type":"response.completed"}\n\n');
    };
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id }, { modelProfiles: [profile], openai: "test-key" });
        let result = "";
        assert.equal(await router.chatCompletionStream([{ role: "user", content: "hello" }], (chunk) => { result += chunk; }), "Hello");
        assert.equal(result, "Hello");
        assert.equal(request.url, "https://api.openai.com/v1/responses");
        assert.equal(request.body.stream, true);
    } finally { global.fetch = original; }
});

test("Responses MCP function call pauses for per-call approval, executes once, and sends result in next request", async () => {
    const original = global.fetch;
    const profile = { id: "responses-mcp-profile", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    const server = { id: "mcp1", name: "Test MCP", url: "https://mcp.example/mcp", allowModelUse: true };
    const values = { provider: "openai", activeModelProfileId: profile.id, mcpServers: [server] };
    const requests = [];
    let toolRuns = 0;
    let approvals = 0;
    global.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push({ url: String(url), body });
        if (requests.length === 1) return new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"resp-call-1","name":"mcp_mcp1_lookup","arguments":"{\\"query\\":\\"safe\\"}"}}\n\ndata: {"type":"response.completed"}\n\n');
        return new Response('data: {"type":"response.output_text.delta","delta":"Approved result used"}\n\ndata: {"type":"response.completed"}\n\n');
    };
    try {
        const router = loadRouter(values, { modelProfiles: [profile], openai: "key" }, {
            listMcpTools: async () => ({ tools: [{ name: "lookup", description: "Read a record", inputSchema: { type: "object", properties: { query: { type: "string" } } } }] }),
            callMcpTool: async (_server, name, args) => { toolRuns += 1; assert.equal(name, "lookup"); assert.deepEqual(args, { query: "safe" }); return { data: "ok" }; },
        });
        const result = await router.chatCompletionStream([{ role: "user", content: "use lookup" }], () => {}, {
            onMcpToolApproval: async (details) => { approvals += 1; assert.equal(details.serverId, "mcp1"); assert.equal(details.toolName, "lookup"); assert.deepEqual(details.arguments, { query: "safe" }); return true; },
        });
        assert.equal(result, "Approved result used");
        assert.equal(approvals, 1);
        assert.equal(toolRuns, 1);
        assert.equal(requests.length, 2);
        assert.equal(requests[0].url, "https://api.openai.com/v1/responses");
        assert.equal(requests[0].body.tools[0].name, "mcp_mcp1_lookup");
        assert.ok(requests[1].body.input.some((item) => item.type === "function_call" && item.call_id === "resp-call-1"));
        assert.ok(requests[1].body.input.some((item) => item.type === "function_call_output" && item.call_id === "resp-call-1" && /untrusted data/.test(item.output)));
    } finally { global.fetch = original; }
});

test("truncated Responses stream never reaches MCP approval or execution", async () => {
    const original = global.fetch;
    const profile = { id: "responses-mcp-truncated", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    let approvals = 0;
    let toolRuns = 0;
    global.fetch = async () => new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"truncated-call","name":"mcp_s1_check","arguments":"{}"}}\n\n');
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id, mcpServers: [{ id: "s1", name: "Server", url: "https://mcp.example/mcp", allowModelUse: true }] }, { modelProfiles: [profile], openai: "key" }, {
            listMcpTools: async () => ({ tools: [{ name: "check", inputSchema: { type: "object", properties: {} } }] }),
            callMcpTool: async () => { toolRuns++; return {}; },
        });
        await assert.rejects(router.chatCompletionStream([{ role: "user", content: "check" }], () => {}, { onMcpToolApproval: async () => { approvals++; return true; } }), /response.completed/);
        assert.equal(approvals, 0);
        assert.equal(toolRuns, 0);
    } finally { global.fetch = original; }
});

test("Responses MCP denial does not invoke the tool and continues with a denial result", async () => {
    const original = global.fetch;
    const profile = { id: "responses-mcp-deny", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    let toolRuns = 0;
    let requestCount = 0;
    let followupBody;
    global.fetch = async (_url, options) => {
        requestCount += 1;
        if (requestCount === 2) followupBody = JSON.parse(options.body);
        return requestCount === 1
            ? new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"deny-call","name":"mcp_s1_check","arguments":"{}"}}\n\ndata: {"type":"response.completed"}\n\n')
            : new Response('data: {"type":"response.output_text.delta","delta":"No tool was run"}\n\ndata: {"type":"response.completed"}\n\n');
    };
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id, mcpServers: [{ id: "s1", name: "Server", url: "https://mcp.example/mcp", allowModelUse: true }] }, { modelProfiles: [profile], openai: "key" }, {
            listMcpTools: async () => ({ tools: [{ name: "check", inputSchema: { type: "object", properties: {} } }] }),
            callMcpTool: async () => { toolRuns += 1; return {}; },
        });
        const result = await router.chatCompletionStream([{ role: "user", content: "check it" }], () => {}, { onMcpToolApproval: async () => false });
        assert.equal(result, "No tool was run");
        assert.equal(toolRuns, 0);
        assert.equal(requestCount, 2);
        assert.ok(followupBody.input.some((item) => item.type === "function_call_output" && /user denied/.test(item.output)));
    } finally { global.fetch = original; }
});

test("Responses handles multiple calls with a separate approval decision for each", async () => {
    const original = global.fetch;
    const profile = { id: "responses-mcp-multiple", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    const requests = [];
    const approved = [];
    const executed = [];
    global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body); requests.push(body);
        if (requests.length > 1) return new Response('data: {"type":"response.output_text.delta","delta":"Done safely"}\n\ndata: {"type":"response.completed"}\n\n');
        const events = ["lookup_one", "lookup_two"].map((name, index) => ({ type: "response.output_item.done", item: { type: "function_call", call_id: "multi-" + (index + 1), name: "mcp_s1_" + name, arguments: "{}" } }));
        events.push({ type: "response.completed" });
        return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""));
    };
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id, mcpServers: [{ id: "s1", name: "Server", url: "https://mcp.example/mcp", allowModelUse: true }] }, { modelProfiles: [profile], openai: "key" }, {
            listMcpTools: async () => ({ tools: ["lookup_one", "lookup_two"].map((name) => ({ name, inputSchema: { type: "object", properties: {} } })) }),
            callMcpTool: async (_server, name) => { executed.push(name); return { ok: true }; },
        });
        const result = await router.chatCompletionStream([{ role: "user", content: "look up both" }], () => {}, {
            onMcpToolApproval: async (details) => { approved.push(details.toolName); return details.toolName === "lookup_one"; },
        });
        if (requests.length > 1) return new Response('data: {"type":"response.output_text.delta","delta":"Done safely"}\n\ndata: {"type":"response.completed"}\n\n');
        assert.deepEqual(approved, ["lookup_one", "lookup_two"]);
        assert.deepEqual(executed, ["lookup_one"]);
        const outputs = requests[1].input.filter((item) => item.type === "function_call_output");
        assert.deepEqual(outputs.map((item) => item.call_id), ["multi-1", "multi-2"]);
        assert.match(outputs[1].output, /user denied/);
    } finally { global.fetch = original; }
});

test("Responses MCP cancellation while approval is pending prevents execution and follow-up requests", async () => {
    const original = global.fetch;
    const profile = { id: "responses-mcp-cancel", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-responses-test", protocol: "responses", apiKey: "" };
    let calls = 0;
    let toolRuns = 0;
    global.fetch = async () => {
        calls += 1;
        return new Response('data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"cancel-call","name":"mcp_s1_check","arguments":"{}"}}\n\ndata: {"type":"response.completed"}\n\n');
    };
    try {
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id, mcpServers: [{ id: "s1", name: "Server", url: "https://mcp.example/mcp", allowModelUse: true }] }, { modelProfiles: [profile], openai: "key" }, {
            listMcpTools: async () => ({ tools: [{ name: "check", inputSchema: { type: "object", properties: {} } }] }),
            callMcpTool: async () => { toolRuns += 1; return {}; },
        });
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 20);
        await assert.rejects(router.chatCompletionStream([{ role: "user", content: "check" }], () => {}, {
            signal: controller.signal,
            onMcpToolApproval: ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true })),
        }), /cancelled/i);
        assert.equal(calls, 1);
        assert.equal(toolRuns, 0);
    } finally { global.fetch = original; }
});

test("Ollama 403 explains how to allow this extension origin without opening Ollama publicly", async () => {
    const originalFetch = global.fetch;
    const originalChrome = global.chrome;
    global.chrome = { runtime: { id: "trust5-test-id" } };
    global.fetch = async () => jsonResponse({ error: "forbidden" }, 403);
    try {
        const router = loadRouter({ provider: "ollama" });
        await assert.rejects(router.chatCompletion([{ role: "user", content: "hello" }]), /OLLAMA_ORIGINS.*chrome-extension:\/\/trust5-test-id.*localhost/s);
    } finally { global.fetch = originalFetch; global.chrome = originalChrome; }
});

test("LM Studio connection failures include endpoint, server-start and origin diagnostics", async () => {
    const original = global.fetch;
    global.fetch = async () => { throw new TypeError("Failed to fetch"); };
    try {
        const router = loadRouter();
        await assert.rejects(router.listCompatibleModels("http://127.0.0.1:1234/v1", "", "LM Studio"), /Could not reach LM Studio at http:\/\/127\.0\.0\.1:1234.*Local Server.*port 1234.*Failed to fetch/s);
    } finally { global.fetch = original; }
});

test("Ollama model removal uses the documented delete endpoint and selected model name", async () => {
    const original = global.fetch;
    let request;
    global.fetch = async (url, options) => { request = { url: String(url), method: options.method, body: JSON.parse(options.body) }; return new Response(null, { status: 200 }); };
    try {
        const router = loadRouter();
        assert.equal(await router.deleteOllamaModel("http://localhost:11434", "qwen-local"), true);
        assert.equal(request.url, "http://localhost:11434/api/delete");
        assert.equal(request.method, "DELETE");
        assert.deepEqual(request.body, { name: "qwen-local" });
    } finally { global.fetch = original; }
});

test("active saved Ollama model profile overrides global provider URL and model", async () => {
    const original = global.fetch;
    let request;
    global.fetch = async (url, options) => { request = { url: String(url), body: JSON.parse(options.body) }; return jsonResponse({ message: { content: "profile works" } }); };
    try {
        const profile = { id: "ollama-profile", provider: "ollama", baseUrl: "http://localhost:11434", model: "qwen-local", apiKey: "" };
        const router = loadRouter({ provider: "openai", activeModelProfileId: profile.id }, { modelProfiles: [profile] });
        assert.equal(await router.chatCompletion([{ role: "user", content: "hello" }]), "profile works");
        assert.equal(request.url, "http://localhost:11434/api/chat");
        assert.equal(request.body.model, "qwen-local");
    } finally { global.fetch = original; }
});

test("mainstream OpenAI-compatible cloud providers route to their configured API base", async () => {
    const original = global.fetch;
    const providers = [
        ["openrouter", "https://openrouter.ai/api/v1"], ["groq", "https://api.groq.com/openai/v1"],
        ["deepseek", "https://api.deepseek.com/v1"], ["mistral", "https://api.mistral.ai/v1"],
        ["xai", "https://api.x.ai/v1"], ["together", "https://api.together.xyz/v1"],
        ["fireworks", "https://api.fireworks.ai/inference/v1"], ["cerebras", "https://api.cerebras.ai/v1"],
        ["perplexity", "https://api.perplexity.ai"], ["arena", "https://api.arena.ai/v1"], ["opencode", "https://opencode.ai/zen/v1"], ["ovhcloud", "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1"], ["lmstudio", "http://127.0.0.1:1234/v1"],
    ];
    try {
        for (const [provider, base] of providers) {
            let request;
            global.fetch = async (url, options) => { request = { url: String(url), headers: options.headers, body: JSON.parse(options.body) }; return jsonResponse({ choices: [{ message: { content: "ok" } }] }); };
            const router = loadRouter({ provider, openaiBaseUrl: "https://legacy.invalid/v1", openaiModel: "legacy-model", compatibleEndpoints: { [provider]: { baseUrl: base, model: "test-model" } } }, provider === "lmstudio" ? {} : { [provider]: "test-key" });
            assert.equal(await router.chatCompletion([{ role: "user", content: "hello" }]), "ok", provider);
            assert.equal(request.url, base + "/chat/completions");
            assert.equal(request.body.model, "test-model");
            if (provider !== "lmstudio") assert.equal(request.headers.Authorization, "Bearer test-key");
        }
    } finally { global.fetch = original; }
});

test("OVHcloud endpoint supports keyless access and sends a key header when supplied", async () => {
    const original = global.fetch;
    const requests = [];
    global.fetch = async (_url, options) => { requests.push(options.headers); return jsonResponse({ choices: [{ message: { content: "ok" } }] }); };
    try {
        const base = "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1";
        const routerWithoutKey = loadRouter({ provider: "ovhcloud", compatibleEndpoints: { ovhcloud: { baseUrl: base, model: "qwen3-vl-30b-a3b" } } }, {});
        assert.equal(await routerWithoutKey.chatCompletion([{ role: "user", content: "hello" }]), "ok");
        assert.equal(requests[0].Authorization, undefined);
        const routerWithKey = loadRouter({ provider: "ovhcloud", compatibleEndpoints: { ovhcloud: { baseUrl: base, model: "qwen3-vl-30b-a3b" } } }, { ovhcloud: "ovh-key" });
        assert.equal(await routerWithKey.chatCompletion([{ role: "user", content: "hello" }]), "ok");
        assert.equal(requests[1].Authorization, "Bearer ovh-key");
    } finally { global.fetch = original; }
});

test("OpenRouter 401 explicitly identifies a missing API key instead of a generic empty auth error", async () => {
    const original = global.fetch;
    global.fetch = async () => jsonResponse({ error: { message: "Missing Authentication header" } }, 401);
    try {
        const router = loadRouter({ provider: "openrouter", compatibleEndpoints: { openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free" } } }, { openrouter: "configured-key" });
        await assert.rejects(router.chatCompletion([{ role: "user", content: "hello" }]), /no valid API key was sent.*OpenRouter provider card.*Save & test/i);
    } finally { global.fetch = original; }
});

test("compatible model discovery labels free OpenRouter catalog entries", async () => {
    const original = global.fetch;
    global.fetch = async () => jsonResponse({ data: [{ id: "vendor/free-model:free" }, { id: "vendor/paid", pricing: { prompt: "0.01", completion: "0.02" } }] });
    try {
        const router = loadRouter();
        const models = await router.listCompatibleModels("https://openrouter.ai/api/v1", "key");
        assert.deepEqual(models, [{ name: "vendor/free-model:free", isFree: true }, { name: "vendor/paid", isFree: false }]);
    } finally { global.fetch = original; }
});

test("image frames are converted to each provider's native vision payload", async () => {
    const original = global.fetch;
    const image = { mimeType: "image/jpeg", data: "QUJD" };
    const cases = [
        ["ollama", {}, (body) => assert.deepEqual(body.messages.at(-1).images, ["QUJD"])],
        ["openai", { openai: "key" }, (body) => assert.equal(body.messages.at(-1).content[1].image_url.url, "data:image/jpeg;base64,QUJD")],
        ["ovhcloud", { ovhcloud: "key" }, (body) => assert.equal(body.messages.at(-1).content[1].image_url.url, "data:image/jpeg;base64,QUJD")],
        ["zai", { zai: "key" }, (body) => assert.equal(body.messages.at(-1).content[1].image_url.url, "data:image/jpeg;base64,QUJD")],
        ["anthropic", { anthropic: "key" }, (body) => assert.equal(body.messages.at(-1).content[1].source.data, "QUJD")],
        ["gemini", { gemini: "key" }, (body) => assert.equal(body.contents.at(-1).parts[1].inlineData.data, "QUJD")],
    ];
    try {
        for (const [provider, keys, verify] of cases) {
            global.fetch = async (_url, options) => {
                verify(JSON.parse(options.body));
                return jsonResponse(provider === "ollama" ? { message: { content: "seen" } }
                    : provider === "anthropic" ? { content: [{ type: "text", text: "seen" }] }
                        : provider === "gemini" ? { candidates: [{ content: { parts: [{ text: "seen" }] } }] }
                            : { choices: [{ message: { content: "seen" } }] });
            };
            const router = loadRouter({ provider }, keys);
            assert.equal(await router.chatCompletion([{ role: "user", content: "Describe this frame", images: [image] }]), "seen");
        }
    } finally { global.fetch = original; }
});

test("missing credentials fail before network access; OpenAI-compatible key is optional", async () => {
    const original = global.fetch;
    global.fetch = async () => jsonResponse({ choices: [{ message: { content: "" } }] });
    try {
        for (const provider of ["openai", "zai", "anthropic", "gemini", "openrouter", "groq", "deepseek", "mistral", "xai", "together", "fireworks", "cerebras", "perplexity", "arena"]) {
            await assert.rejects(loadRouter({ provider }).chatCompletion([]), /API key/);
        }
        const router = loadRouter({ provider: "openai-compatible" });
        assert.equal(await router.chatCompletion([]), "");
    } finally { global.fetch = original; }
});

test("failover classifications cover rate limit, quota, outage, timeout, and reject invalid credentials", () => {
    for (const error of [new Error("429 rate limit"), new Error("402 quota exceeded"), new Error("503 server error"), new Error("Could not connect"), new Error("request timed out")]) assert.equal(classifyFailoverError(error).retry, true, error.message);
    for (const error of [new Error("401 invalid API key"), new Error("400 invalid model")]) assert.equal(classifyFailoverError(error).retry, false, error.message);
});

test("stream model override is respected and Ollama cloud fallback requires explicit consent", async () => {
    const original = global.fetch;
    let calls = [];
    global.fetch = async (url, options) => { calls.push({ url: String(url), body: JSON.parse(options.body) }); return jsonResponse({ message: { content: "local" }, done: true }); };
    try {
        const router = loadRouter({ provider: "ollama", fallbackProviders: ["openai"], autoFailover: true, allowCloudFallback: false }, { openai: "secret" });
        await router.chatCompletionStream([{ role: "user", content: "x" }], () => {}, { model: "override-model" });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].body.model, "override-model");
    } finally { global.fetch = original; }
});

test("automatic routing selects only a fresh tested local profile for local text requests", async () => {
    const original = global.fetch;
    let request;
    global.fetch = async (url, options) => { request = { url: String(url), body: JSON.parse(options.body) }; return jsonResponse({ message: { content: "routed locally" }, done: true }); };
    const now = Date.now();
    const router = loadRouter({ provider: "ollama", autoModelRouting: true, modelIntelligenceResults: [{ id: "better-local", name: "Better local", provider: "ollama", model: "vision-capable-local", capabilities: { text: true }, health: { successRate: 1, sampleCount: 1, latencyMs: 30, lastCheckedAt: now } }] }, { modelProfiles: [{ id: "better-local", provider: "ollama", model: "vision-capable-local", baseUrl: "http://127.0.0.1:11434" }] });
    try {
        assert.equal(await router.chatCompletionStream([{ role: "user", content: "Give me a quick summary" }], () => {}), "routed locally");
        assert.equal(request.body.model, "vision-capable-local");
    } finally { global.fetch = original; }
});

test("automatic routing never changes provider for image requests", async () => {
    const original = global.fetch;
    let request;
    global.fetch = async (url, options) => { request = { url: String(url), body: JSON.parse(options.body) }; return jsonResponse({ message: { content: "image handled" }, done: true }); };
    const now = Date.now();
    const router = loadRouter({ provider: "ollama", autoModelRouting: true, modelIntelligenceResults: [{ id: "cloud", provider: "openai", model: "cloud-vision", capabilities: { text: true, vision: true }, health: { successRate: 1, sampleCount: 5, latencyMs: 30, lastCheckedAt: now } }] }, { openai: "cloud-secret", modelProfiles: [{ id: "cloud", provider: "openai", model: "cloud-vision", baseUrl: "https://api.openai.com/v1", apiKey: "cloud-secret" }] });
    try {
        await router.chatCompletionStream([{ role: "user", content: "Describe this screenshot", images: [{ mimeType: "image/png", data: "aW1hZ2U=" }] }], () => {});
        assert.equal(request.url, "http://localhost:11434/api/chat");
    } finally { global.fetch = original; }
});

test("quota failover uses the selected backup profile's endpoint, model and saved API key", async () => {
    const original = global.fetch;
    const calls = [];
    global.fetch = async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body), headers: options.headers });
        if (calls.length === 1) return jsonResponse({ error: { message: "quota exceeded" } }, 429);
        return new Response('data: {"choices":[{"delta":{"content":"backup reply"}}]}\n\ndata: [DONE]\n\n');
    };
    const backup = { id: "groq-backup", provider: "groq", model: "groq-model", baseUrl: "https://api.groq.com/openai/v1", apiKey: "profile-groq-key" };
    const router = loadRouter({ provider: "ollama", autoFailover: true, allowCloudFallback: true, fallbackProviders: ["groq"] }, { modelProfiles: [backup] });
    try {
        assert.equal(await router.chatCompletionStream([{ role: "user", content: "write a short summary" }], () => {}), "backup reply");
        assert.equal(calls[1].url, "https://api.groq.com/openai/v1/chat/completions");
        assert.equal(calls[1].body.model, "groq-model");
        assert.equal(calls[1].headers.Authorization, "Bearer profile-groq-key");
    } finally { global.fetch = original; }
});

test("Gemini streaming keeps its API key in a header instead of the request URL", async () => {
    const original = global.fetch;
    let request;
    global.fetch = async (url, options) => {
        request = { url: String(url), headers: options.headers };
        return new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n');
    };
    try {
        const router = loadRouter({ provider: "gemini" }, { gemini: "secret-gemini" });
        assert.equal(await router.chatCompletionStream([], () => {}), "ok");
        assert.equal(request.headers["x-goog-api-key"], "secret-gemini");
        assert.equal(request.url.includes("secret-gemini"), false);
    } finally { global.fetch = original; }
});

test("malformed provider stream payloads reject rather than returning an empty success", async () => {
    const original = global.fetch;
    global.fetch = async () => new Response('data: {not-json}\n\n');
    try {
        const router = loadRouter({ provider: "openai", autoFailover: false }, { openai: "key" });
        await assert.rejects(router.chatCompletionStream([], () => {}), /Malformed openai streaming response/i);
    } finally { global.fetch = original; }
});

test("an already aborted stream stops before issuing a provider request", async () => {
    const original = global.fetch;
    let requestCount = 0;
    global.fetch = async () => { requestCount += 1; throw new Error("must not send an aborted request"); };
    try {
        const controller = new AbortController(); controller.abort();
        const router = loadRouter({ provider: "ollama" });
        await assert.rejects(router.chatCompletionStream([], () => {}, { signal: controller.signal }), { name: "AbortError" });
        assert.equal(requestCount, 0);
    } finally { global.fetch = original; }
});

test("a stream error after emitted text never replays to a backup", async () => {
    const original = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls++; return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"message":{"content":"partial"}}\n')); setTimeout(() => controller.error(new Error("network interrupted")), 0); } })); };
    try {
        const router = loadRouter({ provider: "ollama", autoFailover: true, fallbackProviders: ["openai"] }, { openai: "key" });
        let output = "";
        await assert.rejects(router.chatCompletionStream([], (chunk) => { output += chunk; }), /network interrupted/);
        assert.equal(output, "partial");
        assert.equal(calls, 1);
    } finally { global.fetch = original; }
});


test("OpenAI-compatible model tool requests pause for explicit user approval before calling MCP", async () => {
    const original = global.fetch;
    const calls = [];
    const toolName = "mcp_mcp1_lookup";
    global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body); calls.push(body);
        if (calls.length === 1) return new Response([
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: toolName, arguments: JSON.stringify({ id: "note-1" }) } }] } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
            "data: [DONE]", "",
        ].join("\n\n"));
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Here is the note." } }] })}\n\ndata: [DONE]\n\n`);
    };
    let approvedRequest;
    const router = loadRouter({ provider: "openai", mcpServers: [{ id: "mcp1", name: "Notes", url: "https://mcp.example.com", allowModelUse: true }] }, { openai: "openai-key", mcpServerTokens: { mcp1: "mcp-token" } }, {
        listMcpTools: async (server) => { assert.equal(server.token, "mcp-token"); return { tools: [{ name: "lookup", description: "Look up one note", inputSchema: { type: "object", properties: { id: { type: "string" } } } }] }; },
        callMcpTool: async (server, name, args) => { assert.equal(server.id, "mcp1"); assert.equal(name, "lookup"); assert.deepEqual(args, { id: "note-1" }); return { content: [{ type: "text", text: "safe note" }] }; },
    });
    try {
        const final = await router.chatCompletionStream([{ role: "user", content: "Find note note-1" }], () => {}, { onMcpToolApproval: async (request) => { approvedRequest = request; return true; } });
        assert.equal(final, "Here is the note.");
        assert.equal(approvedRequest.serverName, "Notes");
        assert.deepEqual(approvedRequest.arguments, { id: "note-1" });
        assert.equal(calls.length, 2);
        assert.equal(calls[0].tools[0].function.name, toolName);
        assert.equal(calls[1].messages.at(-2).tool_calls[0].id, "call-1");
        assert.match(calls[1].messages.at(-1).content, /untrusted data/);
    } finally { global.fetch = original; }
});

test("MCP tool requests are denied by default when no approval handler is available", async () => {
    const original = global.fetch; const calls = []; let mcpCalls = 0;
    global.fetch = async (_url, options) => {
        const request = JSON.parse(options.body); calls.push(request);
        const content = calls.length === 1
            ? { choices: [{ delta: { tool_calls: [{ index: 0, id: "call-denied", function: { name: "mcp_s1_check", arguments: "{}" } }] } }] }
            : { choices: [{ delta: { content: "No external action was taken." } }] };
        return new Response(`data: ${JSON.stringify(content)}\n\ndata: [DONE]\n\n`);
    };
    const router = loadRouter({ provider: "openai", mcpServers: [{ id: "s1", name: "Server", url: "https://mcp.example.com", allowModelUse: true }] }, { openai: "key" }, {
        listMcpTools: async () => ({ tools: [{ name: "check", inputSchema: { type: "object", properties: {} } }] }),
        callMcpTool: async () => { mcpCalls += 1; return {}; },
    });
    try {
        const final = await router.chatCompletionStream([{ role: "user", content: "Check this" }]);
        assert.equal(final, "No external action was taken.");
        assert.equal(mcpCalls, 0);
        assert.match(calls[1].messages.at(-1).content, /user denied/);
    } finally { global.fetch = original; }
});

test("provider errors surface nested API diagnostics instead of [object Object]", async () => {
    const original = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ error: { code: "invalid_api_key", message: "Check the key in your Arena dashboard" } }), { status: 401, statusText: "Unauthorized" });
    try {
        const router = loadRouter({ provider: "arena", compatibleEndpoints: { arena: { baseUrl: "https://api.arena.ai/v1", model: "arena-auto" } } }, { arena: "test-key" });
        await assert.rejects(router.chatCompletion([{ role: "user", content: "test" }]), /Arena API returned 401: Check the key in your Arena dashboard/);
    } finally { global.fetch = original; }
});
