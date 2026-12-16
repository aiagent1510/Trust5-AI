import React, { useEffect, useMemo, useState } from "react";

const LOCAL_TARGETS = [
    { id: "ollama", label: "Ollama", url: "http://127.0.0.1:11434", kind: "ollama" },
    { id: "lmstudio", label: "LM Studio", url: "http://127.0.0.1:1234", kind: "openai" },
    { id: "lmstudio-alt", label: "LM Studio (alternate port)", url: "http://127.0.0.1:1235", kind: "openai" },
];
const PROVIDER_PATTERNS = [
    { provider: "openai", label: "OpenAI", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/g },
    { provider: "anthropic", label: "Anthropic", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
    { provider: "gemini", label: "Google Gemini", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
    { provider: "groq", label: "Groq", regex: /\bgsk_[A-Za-z0-9_-]{20,}\b/g },
    { provider: "openrouter", label: "OpenRouter", regex: /\bsk-or-v1-[A-Za-z0-9]{32,}\b/g },
    { provider: "deepseek", label: "DeepSeek (possible)", regex: /\bsk-[A-Za-z0-9]{28,}\b/g },
];
const KEY_NAMES = {
    openai: ["OPENAI_API_KEY", "openai"],
    anthropic: ["ANTHROPIC_API_KEY", "anthropic"],
    gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"],
    groq: ["GROQ_API_KEY", "groq"],
    openrouter: ["OPENROUTER_API_KEY", "openrouter"],
    deepseek: ["DEEPSEEK_API_KEY", "deepseek"],
};
const mask = (value) => value.length < 12 ? "••••••••" : value.slice(0, 5) + "••••••••" + value.slice(-4);

export default function LocalTools({ onAddProfile, onImportKey }) {
    const [scanBusy, setScanBusy] = useState(false);
    const [scanStatus, setScanStatus] = useState("Choose a folder to look for local AI servers and API credentials.");
    const [localResults, setLocalResults] = useState([]);
    const [customUrl, setCustomUrl] = useState("http://127.0.0.1:1234");
    const [keyCandidates, setKeyCandidates] = useState([]);
    const [selectedKeys, setSelectedKeys] = useState({});
    const [importStatus, setImportStatus] = useState("");
    const [folderInputKey, setFolderInputKey] = useState(0);
    const discoveredCount = useMemo(() => localResults.reduce((sum, item) => sum + item.models.length, 0), [localResults]);

    const probe = async (target) => {
        const base = target.url.replace(/\/+$/, "");
        const endpoint = target.kind === "ollama" ? base + "/api/tags" : base + "/v1/models";
        const response = await fetch(endpoint, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4500) });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await response.json();
        const models = target.kind === "ollama"
            ? (data.models || []).map((item) => ({ name: item.name, details: [item.details?.parameter_size, item.details?.quantization_level].filter(Boolean).join(" · ") }))
            : (data.data || data.models || []).map((item) => ({ name: typeof item === "string" ? item : item.id || item.name, details: item.owned_by || "LM Studio" })).filter((item) => item.name);
        return { ...target, url: base, models };
    };

    const discoverLocal = async () => {
        setScanBusy(true);
        setLocalResults([]);
        setScanStatus("Checking local Ollama and LM Studio endpoints…");
        const targets = [...LOCAL_TARGETS, { id: "custom", label: "Custom OpenAI-compatible local server", url: customUrl.trim(), kind: "openai" }];
        const settled = await Promise.all(targets.map(async (target) => {
            try { return await probe(target); } catch (error) {
                const message = error.name === "TimeoutError" ? "Timed out" :
                    (target.kind === "ollama" && String(error.message).includes("403")
                        ? "HTTP 403 · Ollama is refusing the Trust5 extension origin. Set OLLAMA_ORIGINS for this extension and restart Ollama."
                        : error.message);
                return { ...target, error: message, models: [] };
            }
        }));
        const found = settled.filter((item) => !item.error && item.models.length);
        setLocalResults(settled);
        setScanStatus(found.length
            ? "Found " + found.length + " local server(s) and " + found.reduce((sum, item) => sum + item.models.length, 0) + " model(s). Select Add beside a model to create its profile."
            : "No models were returned. Check that Ollama or LM Studio is running and that its local API server is enabled. Browser security may also require allowing the Trust5 extension origin.");
        setScanBusy(false);
    };

    useEffect(() => { discoverLocal(); }, []);

    const addDiscoveredModel = (server, model) => {
        const provider = server.kind === "ollama" ? "ollama" : "openai-compatible";
        onAddProfile(provider, model.name, server.kind === "ollama" ? server.url : (server.url.endsWith("/v1") ? server.url : server.url + "/v1"));
    };

    const identifyProvider = (value, context) => {
        const upper = context.toUpperCase();
        for (const [provider, names] of Object.entries(KEY_NAMES)) {
            if (names.some((name) => upper.includes(name.toUpperCase()))) return provider;
        }
        if (value.startsWith("sk-ant-")) return "anthropic";
        if (value.startsWith("AIza")) return "gemini";
        if (value.startsWith("gsk_")) return "groq";
        if (value.startsWith("sk-or-v1-")) return "openrouter";
        if (value.startsWith("sk-")) return "openai";
        return "";
    };

    const scanFiles = async (event) => {
        const files = Array.from(event.target.files || []);
        setKeyCandidates([]);
        setSelectedKeys({});
        setImportStatus("");
        if (!files.length) return;
        if (files.length > 500) {
            setScanStatus("For safety, choose a smaller folder (maximum 500 files per scan).");
            setFolderInputKey((value) => value + 1);
            return;
        }
        setScanBusy(true);
        setScanStatus("Scanning " + files.length + " user-selected files locally in this browser…");
        const found = new Map();
        const allowed = /\.(env|txt|json|ya?ml|toml|ini|config|conf|properties|js|ts|py|sh|ps1)$/i;
        for (const file of files) {
            const path = file.webkitRelativePath || file.name;
            if (/(^|\/)(node_modules|\.git|\.venv|venv|dist|build)(\/|$)/i.test(path) || !allowed.test(file.name) || file.size > 1024 * 1024) continue;
            let source = "";
            try { source = await file.text(); } catch { continue; }
            for (const pattern of PROVIDER_PATTERNS) {
                const matches = source.match(pattern.regex) || [];
                for (const value of matches) {
                    const index = source.indexOf(value);
                    const context = source.slice(Math.max(0, index - 100), Math.min(source.length, index + value.length + 100)) + " " + path;
                    const provider = identifyProvider(value, context) || pattern.provider;
                    const id = provider + ":" + value;
                    if (!found.has(id)) found.set(id, { id, provider, label: PROVIDER_PATTERNS.find((item) => item.provider === provider)?.label || pattern.label, value, path });
                }
            }
        }
        const candidates = Array.from(found.values());
        setKeyCandidates(candidates);
        setSelectedKeys(Object.fromEntries(candidates.map((item) => [item.id, true])));
        setScanStatus(candidates.length
            ? "Found " + candidates.length + " possible credential(s). Review the provider and masked value before importing."
            : "No recognisable API keys found in the selected files.");
        setScanBusy(false);
    };

    const importSelected = async () => {
        const chosen = keyCandidates.filter((item) => selectedKeys[item.id]);
        if (!chosen.length) { setImportStatus("Select at least one key to import."); return; }
        setScanBusy(true);
        let imported = 0;
        for (const item of chosen) {
            try { await onImportKey(item.provider, item.value); imported += 1; } catch (error) {
                setImportStatus("Imported " + imported + " key(s); one failed: " + error.message);
                setScanBusy(false);
                return;
            }
        }
        setImportStatus("Imported " + imported + " approved key(s) into Trust5's local API key settings. The source files were not changed.");
        setScanBusy(false);
    };

    return <div className="trust5-local-tools">
        <section className="trust5-card">
            <div className="trust5-section-heading"><div><h2>Automatic local model discovery</h2><p>Find running Ollama and LM Studio servers, list their installed models and add a model profile without typing model names.</p></div></div>
            <div className="trust5-inline"><button type="button" onClick={discoverLocal} disabled={scanBusy}>{scanBusy ? "Checking…" : "Discover local AI models"}</button><span>Checks Ollama :11434 and LM Studio :1234/:1235.</span></div>
            <label htmlFor="trust5-local-custom-url">Additional local OpenAI-compatible server</label>
            <input id="trust5-local-custom-url" value={customUrl} onChange={(event) => setCustomUrl(event.target.value)} placeholder="http://127.0.0.1:1234" />
            <p className="trust5-progress">{scanStatus}</p>
            {localResults.map((server) => <div className="trust5-local-server" key={server.id}>
                <div className="trust5-local-server-head"><strong>{server.label}</strong><span className={server.error ? "trust5-local-state offline" : "trust5-local-state"}>{server.error || (server.models.length ? "Connected · " + server.models.length + " model(s)" : "Connected · no models listed")}</span></div>
                {server.models.map((model) => <div className="trust5-local-model" key={server.id + ":" + model.name}><span><strong>{model.name}</strong><small>{model.details || server.url}</small></span><button type="button" className="secondary" onClick={() => addDiscoveredModel(server, model)}>Add model</button></div>)}
            </div>)}
            {discoveredCount > 0 && <p className="trust5-footnote">{discoveredCount} installed model(s) discovered. Adding creates a profile; it does not download or move model files.</p>}
        </section>
        <section className="trust5-card">
            <div className="trust5-section-heading"><div><h2>Trust5 Key Finder</h2><p>Scan only a folder you explicitly choose. Files are read locally in this browser; credentials are never uploaded or sent to an AI model.</p></div></div>
            <label htmlFor="trust5-key-folder">Choose a project or configuration folder</label>
            <input key={folderInputKey} id="trust5-key-folder" type="file" multiple webkitdirectory="" directory="" onChange={scanFiles} />
            <p className="trust5-footnote">Scans up to 500 selected text/config files (maximum 1 MB each). It skips common dependency/build folders. It does not scan browser profiles, password stores or the whole PC.</p>
            {keyCandidates.length > 0 && <>
                <div className="trust5-key-finder-list">{keyCandidates.map((item) => <label className="trust5-key-finder-item" key={item.id}>
                    <input type="checkbox" checked={!!selectedKeys[item.id]} onChange={(event) => setSelectedKeys((current) => ({ ...current, [item.id]: event.target.checked }))} />
                    <span><strong>{item.label}</strong><small>{mask(item.value)} · {item.path}</small></span>
                </label>)}</div>
                <div className="trust5-inline"><button type="button" onClick={importSelected} disabled={scanBusy}>{scanBusy ? "Importing…" : "Import selected keys"}</button><span>Nothing is saved until you approve it here.</span></div>
            </>}
            {importStatus && <p className="trust5-progress">{importStatus}</p>}
        </section>
    </div>;
}
