import { StorageCategoryEnum } from "../storage/enums";
import storageManager from "../storage/storageManager";
import {
    CHECK_TIMEOUT_MS,
    createConnectorRecord,
    mcpToolsListRequest,
    normalizeConnectorList,
    parseMcpToolsResponse,
} from "./connectorUtils.cjs";

const CONNECTORS_KEY = "connectorList";

export async function listConnectors() {
    const value = await storageManager.getValue(StorageCategoryEnum.Preferences, CONNECTORS_KEY);
    return normalizeConnectorList(value);
}

export async function addConnector(name, url) {
    const record = createConnectorRecord(name, url);
    const connectors = await listConnectors();
    if (connectors.some((item) => item.url === record.url)) {
        throw new Error("A connector with that URL is already registered.");
    }
    const next = [record, ...connectors];
    await storageManager.setValue(StorageCategoryEnum.Preferences, CONNECTORS_KEY, next);
    return next;
}

export async function removeConnector(connectorId) {
    const connectors = (await listConnectors()).filter((item) => item.id !== String(connectorId));
    await storageManager.setValue(StorageCategoryEnum.Preferences, CONNECTORS_KEY, connectors);
    return connectors;
}

export async function saveConnectors(connectors) {
    await storageManager.setValue(StorageCategoryEnum.Preferences, CONNECTORS_KEY, normalizeConnectorList(connectors));
    return normalizeConnectorList(connectors);
}

/**
 * Probe a streamable-HTTP MCP endpoint with a tools/list JSON-RPC request.
 * Runs from the extension page, which holds <all_urls> host permissions.
 */
export async function checkConnector(url, fetchImpl = fetch) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS) : null;
    try {
        const response = await fetchImpl(String(url), {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
            body: JSON.stringify(mcpToolsListRequest()),
            signal: controller ? controller.signal : undefined,
        });
        if (!response.ok) return { ok: false, error: "The server answered HTTP " + response.status + "." };
        const body = await response.text();
        return parseMcpToolsResponse(body);
    } catch (error) {
        if (error && error.name === "AbortError") return { ok: false, error: "The server did not answer within " + Math.round(CHECK_TIMEOUT_MS / 1000) + " seconds." };
        return { ok: false, error: (error && error.message) || "The connector could not be reached." };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export async function checkAndMarkConnector(connectorId) {
    const connectors = await listConnectors();
    const target = connectors.find((item) => item.id === String(connectorId));
    if (!target) throw new Error("That connector no longer exists.");
    const result = await checkConnector(target.url);
    const next = connectors.map((item) => item.id !== target.id ? item : {
        ...item,
        status: result.ok ? "online" : "error",
        toolCount: result.ok ? result.toolCount : 0,
        lastCheckedAt: new Date().toISOString(),
        lastError: result.ok ? "" : result.error,
        lastTools: result.ok ? result.tools : [],
    });
    await saveConnectors(next);
    return { result, connectors: next };
}
