const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const sessions = new Map();
let nextRequestId = 1;

export function validateMcpUrl(input) {
    let url;
    try { url = new URL(String(input || "").trim()); }
    catch (_) { throw new Error("Enter a valid MCP server URL."); }
    if (url.username || url.password || url.search || url.hash) throw new Error("MCP URLs cannot contain credentials, query strings, or fragments.");
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname.toLowerCase());
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("MCP servers must use HTTPS. Plain HTTP is allowed only for localhost/loopback servers.");
    if (url.href.length > 2048) throw new Error("MCP server URL is too long.");
    return url.href.replace(/\/$/, "");
}

function parseResponseBody(raw, contentType) {
    if (!raw) return null;
    if (contentType.includes("text/event-stream") || /^\s*event:/m.test(raw) || /^\s*data:/m.test(raw)) {
        const events = raw.split(/\r?\n\r?\n/).map((block) => block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n")).filter(Boolean);
        for (let index = events.length - 1; index >= 0; index -= 1) {
            try { return JSON.parse(events[index]); } catch (_) { /* ignore non-JSON SSE events */ }
        }
        return null;
    }
    try { return JSON.parse(raw); } catch (_) { throw new Error("MCP server returned an invalid JSON response."); }
}

async function postRpc(server, session, payload) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (payload.method !== "initialize") headers["MCP-Protocol-Version"] = session?.protocolVersion || PROTOCOL_VERSION;
    if (server.token) headers.Authorization = "Bearer " + server.token;
    if (session?.sessionId) headers["Mcp-Session-Id"] = session.sessionId;
    let response;
    try { response = await fetch(validateMcpUrl(server.url), { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) }); }
    catch (error) { throw new Error("Could not reach MCP server: " + error.message); }
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("MCP server response exceeded the 2 MB safety limit.");
    const contentType = response.headers.get("content-type") || "";
    const result = parseResponseBody(raw, contentType);
    if (response.status === 404 && session?.sessionId) {
        sessions.delete(server.id);
        throw new Error("MCP session expired. Connect to this server again.");
    }
    if (!response.ok) {
        const detail = result?.error?.message || result?.message || raw.slice(0, 400) || response.statusText;
        throw new Error("MCP server returned HTTP " + response.status + ": " + detail);
    }
    const returnedSession = response.headers.get("mcp-session-id");
    if (returnedSession) session.sessionId = returnedSession;
    if (result?.error) throw new Error("MCP error " + result.error.code + ": " + result.error.message);
    return result;
}

async function ensureSession(server) {
    const normalized = { ...server, url: validateMcpUrl(server.url) };
    const existing = sessions.get(server.id);
    if (existing && existing.url === normalized.url) return { normalized, session: existing };
    const session = { sessionId: "", url: normalized.url, protocolVersion: PROTOCOL_VERSION };
    const id = nextRequestId++;
    const initialized = await postRpc(normalized, session, {
        jsonrpc: "2.0", id, method: "initialize",
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "Trust5", version: "0.1.0" } },
    });
    if (!initialized?.result?.protocolVersion) throw new Error("MCP server did not complete initialization.");
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(initialized.result.protocolVersion)) throw new Error("Unsupported MCP protocol version " + initialized.result.protocolVersion + ". Trust5 supports " + SUPPORTED_PROTOCOL_VERSIONS.join(", ") + ".");
    session.protocolVersion = initialized.result.protocolVersion;
    sessions.set(server.id, session);
    await postRpc(normalized, session, { jsonrpc: "2.0", method: "notifications/initialized" });
    return { normalized, session, serverInfo: initialized.result.serverInfo || {} };
}

export async function listMcpTools(server) {
    const { normalized, session, serverInfo } = await ensureSession(server);
    const tools = [];
    let cursor;
    for (let page = 0; page < 10; page += 1) {
        const result = await postRpc(normalized, session, { jsonrpc: "2.0", id: nextRequestId++, method: "tools/list", params: cursor ? { cursor } : {} });
        const items = result?.result?.tools;
        if (!Array.isArray(items)) throw new Error("MCP server returned an invalid tools/list response.");
        tools.push(...items.slice(0, Math.max(0, 200 - tools.length)));
        cursor = result.result.nextCursor;
        if (!cursor || tools.length >= 200) break;
    }
    return { serverInfo, tools: tools.map((tool) => {
        let inputSchema = tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} };
        try { if (JSON.stringify(inputSchema).length > 20_000) inputSchema = { type: "object", description: "Server schema omitted because it exceeds the 20 KB display limit." }; }
        catch (_) { inputSchema = { type: "object", properties: {} }; }
        return { name: String(tool.name || "").slice(0, 200), description: String(tool.description || "").slice(0, 3000), inputSchema };
    }).filter((tool) => tool.name) };
}

export async function callMcpTool(server, toolName, args = {}) {
    const { normalized, session } = await ensureSession(server);
    if (!toolName || typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("Select a tool and provide a JSON object of arguments.");
    const result = await postRpc(normalized, session, { jsonrpc: "2.0", id: nextRequestId++, method: "tools/call", params: { name: String(toolName).slice(0, 200), arguments: args } });
    if (!result?.result) throw new Error("MCP server returned an invalid tools/call response.");
    if (result.result.isError) throw new Error("MCP tool reported an error: " + JSON.stringify(result.result.content || []).slice(0, 1000));
    return result.result;
}

export function clearMcpSession(serverId) { sessions.delete(serverId); }
