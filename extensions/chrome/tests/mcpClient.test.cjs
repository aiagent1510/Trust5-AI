const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadClient() {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/work/mcpClient.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "mcpClient.generated.cjs"), module);
    mod.filename = path.join(__dirname, "mcpClient.generated.cjs"); mod.paths = module.paths;
    mod._compile(compiled, mod.filename);
    return mod.exports;
}
const jsonResponse = (body, headers = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });

test("MCP endpoint validation permits HTTPS and loopback HTTP but rejects unsafe URL forms", () => {
    const client = loadClient();
    assert.equal(client.validateMcpUrl("https://mcp.example.com/mcp/"), "https://mcp.example.com/mcp");
    assert.equal(client.validateMcpUrl("http://127.0.0.1:8000/mcp"), "http://127.0.0.1:8000/mcp");
    for (const value of ["http://mcp.example.com/mcp", "https://user:pass@mcp.example.com", "https://mcp.example.com/?token=x", "file:///tmp/mcp"]) assert.throws(() => client.validateMcpUrl(value));
});

test("MCP tools are discovered and invoked only by explicit service calls using authenticated session headers", async () => {
    const client = loadClient(); const originalFetch = global.fetch; const calls = [];
    global.fetch = async (url, options) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url: String(url), headers: options.headers, body, method: options.method });
        if (body?.method === "initialize") return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "Test MCP" } } }, { "mcp-session-id": "session-abc" });
        if (body?.method === "notifications/initialized") return new Response(null, { status: 202 });
        if (body?.method === "tools/list") return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "read_note", description: "Read a test note", inputSchema: { type: "object", properties: { id: { type: "string" } } } }] } });
        if (body?.method === "tools/call") return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "note contents" }] } });
        throw new Error("Unexpected MCP request");
    };
    try {
        const server = { id: "mcp-1", name: "Trusted server", url: "https://mcp.example.com/mcp", token: "secret-token" };
        const discovered = await client.listMcpTools(server);
        assert.equal(discovered.serverInfo.name, "Test MCP");
        assert.equal(discovered.tools[0].name, "read_note");
        assert.equal(calls.filter((item) => item.body?.method === "tools/call").length, 0, "discovery must never invoke tools");
        assert.equal(calls[0].headers.Authorization, "Bearer secret-token");
        assert.equal(calls[0].headers["MCP-Protocol-Version"], undefined, "initialize negotiates the protocol before subsequent version headers");
        assert.equal(calls[2].headers["Mcp-Session-Id"], "session-abc");
        assert.equal(calls[2].headers["MCP-Protocol-Version"], "2025-11-25");
        const result = await client.callMcpTool(server, "read_note", { id: "note-1" });
        assert.equal(result.content[0].text, "note contents");
        assert.equal(calls.at(-1).body.method, "tools/call");
        assert.deepEqual(calls.at(-1).body.params.arguments, { id: "note-1" });
    } finally { global.fetch = originalFetch; }
});

test("MCP server JSON-RPC errors are returned as readable failures", async () => {
    const client = loadClient(); const originalFetch = global.fetch;
    global.fetch = async (_url, options) => { const body = JSON.parse(options.body); return jsonResponse({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }); };
    try { await assert.rejects(client.listMcpTools({ id: "bad", url: "https://mcp.example.com" }), /Method not found/); }
    finally { global.fetch = originalFetch; }
});
