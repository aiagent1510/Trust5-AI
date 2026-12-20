const EXCLUDED_KEYS = new Set(["companion", "companion_token", "mcpServerTokens"]);
const NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export function isVaultEligibleKey(key) {
    return typeof key === "string" && NAME_RE.test(key) && !EXCLUDED_KEYS.has(key) && !key.endsWith("_created_at");
}

export function normalizeCompanionBaseUrl(value) {
    let parsed;
    try { parsed = new URL(value || "http://127.0.0.1:43127"); } catch (_) {
        throw new Error("Companion URL is not valid.");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Companion URL must use HTTP or HTTPS.");
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname)) {
        throw new Error("For security, Trust5 connects only to a Companion on this PC.");
    }
    return parsed.origin;
}

function vaultError(error, action) {
    if (error && error.code === "VAULT_UNAVAILABLE") return error;
    if (error && error.name === "TypeError") {
        const next = new Error("Windows Companion is offline. Start Trust5 Companion to " + action + ".");
        next.code = "VAULT_UNAVAILABLE";
        return next;
    }
    return error;
}

async function request(baseUrl, token, route, options = {}) {
    if (typeof token !== "string" || token.length < 32) throw new Error("Enter the Windows Companion pairing token first.");
    let response;
    try {
        response = await fetch(normalizeCompanionBaseUrl(baseUrl) + route, {
            ...options,
            headers: {
                Accept: "application/json",
                Authorization: "Bearer " + token,
                ...(options.body ? { "Content-Type": "application/json" } : {}),
            },
            cache: "no-store",
        });
    } catch (error) {
        throw vaultError(error, "use the DPAPI secret vault");
    }
    let data = {};
    try { data = await response.json(); } catch (_) { data = {}; }
    if (response.status === 404) return null;
    if (!response.ok) {
        const message = response.status === 401
            ? "Companion rejected the pairing token while opening the DPAPI vault."
            : response.status === 501
                ? "Windows DPAPI secret storage is available only on Windows."
                : (data.error || "Companion vault returned HTTP " + response.status + ".");
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function getVaultSecret(baseUrl, token, name) {
    const result = await request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name));
    if (!result) return null;
    return typeof result.value === "string" ? result.value : null;
}

export async function putVaultSecret(baseUrl, token, name, value) {
    await request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name), {
        method: "PUT",
        body: JSON.stringify({ value }),
    });
    return true;
}

export async function deleteVaultSecret(baseUrl, token, name) {
    await request(baseUrl, token, "/v1/secrets/" + encodeURIComponent(name), { method: "DELETE" });
    return true;
}

export async function listVaultSecrets(baseUrl, token) {
    const result = await request(baseUrl, token, "/v1/secrets");
    return Array.isArray(result?.secrets) ? result.secrets : [];
}
