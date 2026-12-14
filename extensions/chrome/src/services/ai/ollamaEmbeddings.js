const trimSlash = (value) => String(value || "http://localhost:11434").replace(/\/+$/, "");

export async function createOllamaEmbeddings(texts, options = {}) {
    const input = (Array.isArray(texts) ? texts : [texts]).map((value) => String(value || ""));
    if (!input.length || input.every((value) => !value.trim())) return [];
    const model = String(options.model || "nomic-embed-text").trim();
    const baseUrl = trimSlash(options.baseUrl);
    const response = await fetch(baseUrl + "/api/embed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, input }),
    });
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { raw }; }
    if (!response.ok) {
        const detail = data.error || data.message || response.statusText;
        throw new Error("Ollama embeddings returned " + response.status + ": " + detail);
    }
    if (!Array.isArray(data.embeddings) || data.embeddings.length !== input.length) {
        throw new Error("Ollama returned an unexpected embeddings response.");
    }
    return data.embeddings.map((vector) => {
        if (!Array.isArray(vector) || !vector.length || vector.some((value) => !Number.isFinite(Number(value)))) {
            throw new Error("Ollama returned an invalid embedding vector.");
        }
        return vector.map(Number);
    });
}

import vectorUtils from "./providerUtils.cjs";

export const cosineSimilarity = vectorUtils.cosineSimilarity;
