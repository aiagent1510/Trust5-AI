const DEFAULT_BASE_URL = "http://127.0.0.1:11434/v1";
const MAX_OUTPUT = 24000;

function getWorkerConfig(env = process.env) {
    const baseUrl = env.TRUST5_AI_BASE_URL || DEFAULT_BASE_URL;
    const model = env.TRUST5_AI_MODEL || "";
    const apiKey = env.TRUST5_AI_API_KEY || "ollama";
    if (!model) return null;
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("AI endpoint must use HTTP or HTTPS.");
    if (url.username || url.password) throw new Error("Do not put credentials in the AI endpoint URL; use TRUST5_AI_API_KEY.");
    return { baseUrl: url.origin + url.pathname.replace(/\\/$/, ""), model, apiKey };
}

async function executeTextTask(task, options = {}) {
    const config = options.config || getWorkerConfig(options.env || process.env);
    if (!config) throw new Error("AI worker is not configured. Set TRUST5_AI_MODEL and TRUST5_AI_BASE_URL.");
    const fetchImpl = options.fetch || fetch;
    const response = await fetchImpl(config.baseUrl.replace(/\\/$/, "") + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + config.apiKey },
        body: JSON.stringify({
            model: config.model,
            temperature: 0.2,
            messages: [
                { role: "system", content: "You are the Trust5 task worker. Complete the user's requested text/research/planning task and return a concise, useful result. You cannot access the user's computer, files, browser, accounts, or execute commands. Never claim to have performed actions outside this response." },
                { role: "user", content: String(task.instruction || "").slice(0, 12000) }
            ]
        }),
        signal: options.signal
    });
    if (!response.ok) throw new Error("AI provider returned HTTP " + response.status + ".");
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("AI provider returned no task result.");
    return content.trim().slice(0, MAX_OUTPUT);
}

module.exports = { getWorkerConfig, executeTextTask };
