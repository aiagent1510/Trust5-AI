const test = require("node:test");
const assert = require("node:assert/strict");
const {
    validateConnectorUrl,
    createConnectorRecord,
    normalizeConnectorList,
    mcpToolsListRequest,
    parseMcpToolsResponse,
} = require("../src/services/connectors/connectorUtils.cjs");

test("connector URLs must be http(s) without inline credentials", () => {
    assert.equal(validateConnectorUrl("https://mcp.example.com/mcp"), "https://mcp.example.com/mcp");
    assert.equal(validateConnectorUrl("http://localhost:8765/mcp"), "http://localhost:8765/mcp");
    assert.throws(() => validateConnectorUrl(""), /Enter the MCP server URL/);
    assert.throws(() => validateConnectorUrl("ftp://example.com"), /http or https/);
    assert.throws(() => validateConnectorUrl("not a url"), /not a valid URL/);
    assert.throws(() => validateConnectorUrl("https://user:pass@example.com/mcp"), /Remove credentials/);
});

test("connector records require a name and a valid URL", () => {
    const record = createConnectorRecord("  GitHub MCP  ", "https://mcp.example.com/mcp", { id: "c-1", toolCount: 4 });
    assert.equal(record.name, "GitHub MCP");
    assert.equal(record.kind, "mcp");
    assert.equal(record.toolCount, 4);
    assert.throws(() => createConnectorRecord("", "https://mcp.example.com/mcp"), /Give the connector a name/);
    assert.throws(() => createConnectorRecord("Broken", "nope"), /not a valid URL/);
});

test("connector list normalization caps size and repairs defaults", () => {
    const list = Array.from({ length: 15 }, (_, index) => createConnectorRecord("Connector " + index, "https://mcp" + index + ".example.com/mcp"));
    const normalized = normalizeConnectorList([...list, { id: "z" }, null]);
    assert.equal(normalized.length, 12);
    normalized.forEach((connector) => {
        assert.equal(connector.kind, "mcp");
        assert.ok(connector.createdAt);
    });
    assert.deepEqual(normalizeConnectorList(undefined), []);
});

test("JSON-RPC tools/list request uses the MCP shape", () => {
    const request = mcpToolsListRequest();
    assert.equal(request.jsonrpc, "2.0");
    assert.equal(request.method, "tools/list");
    assert.ok(request.id);
});

test("MCP responses parse as JSON, streamable HTTP and errors", () => {
    const json = parseMcpToolsResponse(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "search" }, { name: "read" }, {}] } }));
    assert.equal(json.ok, true);
    assert.equal(json.toolCount, 3);
    assert.deepEqual(json.tools, ["search", "read"]);

    const streamed = parseMcpToolsResponse("event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"tools\":[{\"name\":\"search\"}]}}\r\n\r\n");
    assert.equal(streamed.ok, true);
    assert.equal(streamed.toolCount, 1);

    assert.equal(parseMcpToolsResponse("").ok, false);
    const failed = parseMcpToolsResponse(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } }));
    assert.equal(failed.ok, false);
    assert.match(failed.error, /Method not found/);
    const notTools = parseMcpToolsResponse(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
    assert.equal(notTools.ok, false);
    assert.match(notTools.error, /tools list/);
    const junk = parseMcpToolsResponse("data: not-json\n");
    assert.equal(junk.ok, false);
});
