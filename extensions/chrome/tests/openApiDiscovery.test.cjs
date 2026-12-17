const test = require("node:test");
const assert = require("node:assert/strict");
const { safeHttpUrl, readResponseTextLimited, discoverOpenAiCompatibleApi } = require("../src/services/ai/openApiDiscovery.cjs");

test("OpenAPI discovery derives an OpenAI chat base URL and capabilities", () => {
    const spec = {
        openapi: "3.1.0", info: { title: "Kepler endpoint", version: "0.3.14" },
        servers: [{ url: "https://api.example.test" }],
        paths: { "/v1/chat/completions": { post: {} }, "/v1/models": { get: {} } },
    };
    assert.deepEqual(discoverOpenAiCompatibleApi(spec, "https://api.example.test/openapi.json"), {
        baseUrl: "https://api.example.test/v1", chatPath: "/v1/chat/completions", responsePath: "", protocol: "chat-completions", modelDiscovery: true, title: "Kepler endpoint", version: "0.3.14",
    });
});

test("OpenAPI discovery chooses Responses mode for a Responses-only specification", () => {
    const spec = { openapi: "3.1.0", info: { title: "Responses service" }, servers: [{ url: "https://api.example.test/v1" }], paths: { "/v1/responses": { post: {} } } };
    const found = discoverOpenAiCompatibleApi(spec, "https://api.example.test/openapi.json");
    assert.equal(found.protocol, "responses");
    assert.equal(found.responsePath, "/v1/responses");
    assert.equal(found.baseUrl, "https://api.example.test/v1");
});

test("OpenAPI server URLs that already include the API prefix are not duplicated", () => {
    const spec = { openapi: "3.0.0", servers: [{ url: "https://api.example.test/v1" }], paths: { "/v1/chat/completions": { post: {} } } };
    assert.equal(discoverOpenAiCompatibleApi(spec, "https://api.example.test/spec.json").baseUrl, "https://api.example.test/v1");
});

test("OpenAPI scan rejects unsafe URL schemes, embedded credentials and unsupported-only APIs", () => {
    assert.throws(() => safeHttpUrl("http://public.example/api.json"), /Only HTTPS URLs/);
    assert.throws(() => safeHttpUrl("https://user:secret@example.test/openapi.json"), /URL credentials/);
    assert.equal(safeHttpUrl("http://127.0.0.1:4321/openapi.json").hostname, "127.0.0.1");
    assert.throws(() => discoverOpenAiCompatibleApi({ openapi: "3.0.0", paths: { "/v1/models": { get: {} } } }, "https://api.example.test/spec.json"), /No POST \/chat\/completions or POST \/responses/);
});

test("OpenAPI spec reader enforces declared and streaming byte limits", async () => {
    const normal = new Response('{"ok":true}', { headers: { "content-length": "11" } });
    assert.equal(await readResponseTextLimited(normal, 20), '{"ok":true}');
    const tooLarge = new Response("x".repeat(24));
    await assert.rejects(readResponseTextLimited(tooLarge, 10), /larger than/);
    const declaredTooLarge = new Response("{}", { headers: { "content-length": "99" } });
    await assert.rejects(readResponseTextLimited(declaredTooLarge, 10), /larger than/);
});
