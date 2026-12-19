"use strict";

/**
 * Pure helpers for Trust5 connectors (ChatGPT "Plugins / Add custom MCP server" parity).
 * A connector is a registered MCP (Model Context Protocol) endpoint. The UI
 * stores it, checks which tools it exposes over JSON-RPC, and the provider
 * tool runtime is the execution path once a tool-calling model is active.
 */

const MAX_CONNECTORS = 12;
const MAX_CONNECTOR_NAME = 80;
const MAX_CONNECTOR_URL = 2000;
const CHECK_TIMEOUT_MS = 8000;

function cleanConnectorName(name) {
    return String(name || "").trim().slice(0, MAX_CONNECTOR_NAME);
}

function validateConnectorUrl(url) {
    const raw = String(url || "").trim();
    if (!raw) throw new Error("Enter the MCP server URL.");
    if (raw.length > MAX_CONNECTOR_URL) throw new Error("The MCP server URL is too long.");
    let parsed;
    try {
        parsed = new URL(raw);
    } catch (error) {
        throw new Error("That is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("MCP server URLs must use http or https.");
    }
    if (parsed.username || parsed.password) {
        throw new Error("Remove credentials from the URL; use a token in the server instead.");
    }
    return raw;
}

function createConnectorRecord(name, url, options = {}) {
    const connectorName = cleanConnectorName(name);
    const cleanUrl = validateConnectorUrl(url);
    if (!connectorName) throw new Error("Give the connector a name.");
    return {
        id: options.id || ("connector-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)),
        name: connectorName,
        url: cleanUrl,
        kind: "mcp",
        status: options.status || "configured",
        lastCheckedAt: options.lastCheckedAt || "",
        toolCount: typeof options.toolCount === "number" ? options.toolCount : 0,
        createdAt: new Date().toISOString(),
    };
}

function normalizeConnectorList(value) {
    if (!Array.isArray(value)) return [];
    return value
        .filter((connector) => connector && connector.id && typeof connector.name === "string" && connector.name.trim() && typeof connector.url === "string" && connector.url.trim())
        .map((connector) => {
            let url = connector.url.trim();
            try {
                url = validateConnectorUrl(url);
            } catch (error) {
                url = connector.url.trim();
            }
            return {
                ...connector,
                name: cleanConnectorName(connector.name),
                url: url.slice(0, MAX_CONNECTOR_URL),
                kind: connector.kind || "mcp",
                status: connector.status || "configured",
                lastCheckedAt: connector.lastCheckedAt || "",
                toolCount: Number(connector.toolCount) || 0,
                createdAt: connector.createdAt || new Date().toISOString(),
            };
        })
        .slice(0, MAX_CONNECTORS);
}

function mcpToolsListRequest() {
    return { jsonrpc: "2.0", id: 1, method: "tools/list" };
}

function parseMcpToolsResponse(body) {
    const raw = String(body || "").trim();
    if (!raw) return { ok: false, error: "The server returned an empty response." };
    let payload = null;
    if (raw.startsWith("{")) {
        try {
            payload = JSON.parse(raw);
        } catch (error) {
            return { ok: false, error: "The server response was not valid JSON." };
        }
    } else {
        // Streamable HTTP transport: take the last JSON-RPC data line.
        const dataLines = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter(Boolean);
        const candidate = dataLines.length ? dataLines[dataLines.length - 1] : "";
        try {
            payload = candidate ? JSON.parse(candidate) : null;
        } catch (error) {
            payload = null;
        }
        if (!payload) return { ok: false, error: "The server response was not a JSON-RPC or streamable MCP reply." };
    }
    if (payload.error) {
        return { ok: false, error: "MCP error " + (payload.error.code || "") + ": " + (payload.error.message || "Unknown server error.") };
    }
    const tools = Array.isArray(payload.result && payload.result.tools) ? payload.result.tools : [];
    if (!tools.length && !(payload.result && (payload.result.tools || "tools" in payload.result))) {
        return { ok: false, error: "The server did not return a tools list. Confirm the URL is an MCP streamable HTTP endpoint." };
    }
    return {
        ok: true,
        toolCount: tools.length,
        tools: tools.map((tool) => String(tool && tool.name || "").trim()).filter(Boolean).slice(0, 10),
    };
}

module.exports = {
    MAX_CONNECTORS,
    MAX_CONNECTOR_NAME,
    MAX_CONNECTOR_URL,
    CHECK_TIMEOUT_MS,
    validateConnectorUrl,
    createConnectorRecord,
    normalizeConnectorList,
    mcpToolsListRequest,
    parseMcpToolsResponse,
};
