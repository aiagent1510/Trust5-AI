import React, { useState } from "react";
import "./LocalKeyFinderPanel.css";

const KEY_PATTERNS = [
    /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    /\bgsk_[A-Za-z0-9_-]{20,}\b/g,
    /\bsk-or-v1-[A-Za-z0-9]{32,}\b/g,
    /\bxai-[A-Za-z0-9_-]{20,}\b/g,
    /\bzai-[A-Za-z0-9_-]{20,}\b/g,
    /\bsk-[A-Za-z0-9_-]{24,}\b/g,
];
const ALLOWED_FILE = /\.(env|txt|json|ya?ml|toml|ini|config|conf|properties|js|ts|py|sh|ps1)$/i;
const MASK = (value) => value.length < 12 ? "••••••••" : value.slice(0, 5) + "••••••••" + value.slice(-4);

function identifyProvider(value, context) {
    const text = String(context || "").toLowerCase();
    if (value.startsWith("sk-ant-") || /anthropic_api_key|anthropic/.test(text)) return "anthropic";
    if (value.startsWith("AIza") || /gemini_api_key|google_api_key|google_generative_ai/.test(text)) return "gemini";
    if (value.startsWith("gsk_") || /groq_api_key|groq/.test(text)) return "groq";
    if (value.startsWith("sk-or-v1-") || /openrouter_api_key|openrouter/.test(text)) return "openrouter";
    if (value.startsWith("xai-") || /xai_api_key|xai/.test(text)) return "xai";
    if (value.startsWith("zai-") || /zai_api_key|z\.ai|zhipu/.test(text)) return "zai";
    if (/deepseek_api_key|deepseek/.test(text)) return "deepseek";
    if (/mistral_api_key|mistral/.test(text)) return "mistral";
    if (/together_api_key|together/.test(text)) return "together";
    if (/fireworks_api_key|fireworks/.test(text)) return "fireworks";
    if (/cerebras_api_key|cerebras/.test(text)) return "cerebras";
    if (/openai_compatible_api_key|openai_compatible/.test(text)) return "openai-compatible";
    if (value.startsWith("sk-proj-") || /openai_api_key|openai_key/.test(text)) return "openai";
    // Generic sk- values are ambiguous; never guess OpenAI vs DeepSeek.
    return "";
}

export default function LocalKeyFinderPanel({ onImportKey }) {
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("Choose a project or configuration folder. Nothing is scanned until you select it.");
    const [candidates, setCandidates] = useState([]);
    const [selected, setSelected] = useState({});
    const [folderKey, setFolderKey] = useState(0);

    const scanFiles = async (event) => {
        const files = Array.from(event.target.files || []);
        setCandidates([]);
        setSelected({});
        if (!files.length) return;
        if (files.length > 500) {
            setStatus("For safety, select a smaller folder (maximum 500 files per scan).");
            setFolderKey((value) => value + 1);
            return;
        }
        setBusy(true);
        setStatus("Reading " + files.length + " selected files locally in this browser…");
        const found = new Map();
        let scanned = 0;
        for (const file of files) {
            const path = file.webkitRelativePath || file.name;
            if (/(^|\/)(node_modules|\.git|\.venv|venv|dist|build|vendor)(\/|$)/i.test(path)) continue;
            if (!ALLOWED_FILE.test(file.name) && !/^\.env(?:\..*)?$/i.test(file.name)) continue;
            if (file.size > 1024 * 1024) continue;
            let source = "";
            try { source = await file.text(); scanned += 1; } catch (_) { continue; }
            for (const pattern of KEY_PATTERNS) {
                pattern.lastIndex = 0;
                for (const match of source.matchAll(pattern)) {
                    const value = match[0];
                    const index = match.index || 0;
                    const context = source.slice(Math.max(0, index - 120), Math.min(source.length, index + value.length + 120)) + " " + path;
                    const provider = identifyProvider(value, context);
                    if (!provider) continue;
                    const id = provider + ":" + value;
                    if (!found.has(id)) found.set(id, {
                        id: provider + ":" + found.size,
                        provider,
                        value,
                        path,
                    });
                }
            }
        }
        const results = Array.from(found.values());
        setCandidates(results);
        setSelected(Object.fromEntries(results.map((item) => [item.id, true])));
        setStatus(results.length
            ? "Scanned " + scanned + " eligible file(s). Found " + results.length + " possible provider credential(s). Review each source before importing."
            : "Scanned " + scanned + " eligible file(s). No recognisable provider credentials were found.");
        setBusy(false);
    };

    const importSelected = async () => {
        const approved = candidates.filter((item) => selected[item.id]);
        if (!approved.length) { setStatus("Select at least one credential to import."); return; }
        if (!window.confirm("Import " + approved.length + " selected credential(s) into Trust5's encrypted local API-key storage? The source files will not be changed.")) return;
        setBusy(true);
        let imported = 0;
        try {
            for (const item of approved) {
                await onImportKey(item.provider, item.value);
                imported += 1;
            }
            setCandidates([]);
            setSelected({});
            setStatus("Imported " + imported + " approved credential(s) into this Chrome profile. Trust5 did not upload or test them.");
        } catch (error) {
            setStatus("Imported " + imported + " credential(s); the next import failed: " + (error?.message || error));
        } finally {
            setBusy(false);
        }
    };

    return <section className="trust5-card trust5-key-finder">
        <div className="trust5-section-heading"><div><h2>Local API key finder</h2><p>Find existing provider credentials in a folder you explicitly choose. Files are read locally in this browser; keys are never uploaded, sent to Scout or tested automatically.</p></div></div>
        <label htmlFor="trust5-key-finder-folder">Choose a project or configuration folder</label>
        <input key={folderKey} id="trust5-key-finder-folder" type="file" multiple webkitdirectory="" directory="" onChange={scanFiles} disabled={busy} />
        <p className="trust5-key-finder-note">Scans up to 500 selected text/config files (maximum 1 MB each). Skips dependency, build and vendor folders. It does not scan browser profiles, password stores or the whole PC. Generic sk- tokens are not imported unless the surrounding file identifies their provider.</p>
        <p className="trust5-key-finder-status" role="status">{status}</p>
        {candidates.length > 0 && <>
            <div className="trust5-key-finder-list">{candidates.map((item) => <label className="trust5-key-finder-item" key={item.id}>
                <input type="checkbox" checked={!!selected[item.id]} onChange={(event) => setSelected((current) => ({ ...current, [item.id]: event.target.checked }))} disabled={busy} />
                <span><strong>{item.provider}</strong><small>{MASK(item.value)} · {item.path}</small></span>
            </label>)}</div>
            <button type="button" onClick={importSelected} disabled={busy || !candidates.some((item) => selected[item.id])}>{busy ? "Importing…" : "Import selected credentials"}</button>
        </>}
    </section>;
}
