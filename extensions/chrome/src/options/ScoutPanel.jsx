import React, { useMemo, useState } from "react";
import scoutUtils from "../services/ai/scoutUtils.cjs";
import { toolCompletion } from "../services/ai/providerRouter";
import "./ScoutPanel.css";

const {
    MAX_SCOUT_ROUNDS,
    SCOUT_SYSTEM_PROMPT,
    searchCatalog,
    catalogEntry,
    parseScoutReply,
    executeScoutTool,
    searchDirectory,
    directoryCount,
} = scoutUtils;

const SCOUT_TOOLS = [
    { type: "function", function: { name: "catalog_search", description: "Search the bundled provider catalogue. Free-tier tags are discovery hints, not guarantees.", parameters: { type: "object", properties: { query: { type: "string" }, freeOnly: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"] } } },
    { type: "function", function: { name: "free_providers", description: "List local and providers marked as free-tier candidates for further verification.", parameters: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20 } } } } },
    { type: "function", function: { name: "directory_search", description: "Search the curated Free API Directory for public APIs across weather, geo, finance, data, search, media and infrastructure. The results are discovery candidates; verify current official terms and quotas.", parameters: { type: "object", properties: { query: { type: "string" }, category: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 30 } }, required: ["query"] } } },
    { type: "function", function: { name: "web_search", description: "Search the public web for current official provider documentation, endpoints, model availability, free-tier quotas and terms.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
];

export default function ScoutPanel({ onAddProvider = () => {}, hasActiveModel = false, activeModelName = "" }) {
    const [query, setQuery] = useState("");
    const [freeOnly, setFreeOnly] = useState(true);
    const [prompt, setPrompt] = useState("Find the best reliable free or low-cost model APIs for coding and research. Verify current limits and official endpoints.");
    const [answer, setAnswer] = useState("");
    const [recommendedIds, setRecommendedIds] = useState([]);
    const [sources, setSources] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [addedIds, setAddedIds] = useState([]);
    const [directoryQuery, setDirectoryQuery] = useState("");

    const providers = useMemo(() => searchCatalog(query, { freeOnly, limit: 40 }), [query, freeOnly]);
    const directoryEntries = useMemo(() => searchDirectory(directoryQuery, { limit: 30 }), [directoryQuery]);

    const askScout = async () => {
        const request = String(prompt || "").trim().slice(0, 1800);
        if (!request) { setError("Enter what you want Scout to research."); return; }
        if (!hasActiveModel) { setError("Add and select a model profile before asking Scout to reason over provider research."); return; }
        setBusy(true);
        setError("");
        setAnswer("");
        setRecommendedIds([]);
        setSources([]);
        const messages = [
            { role: "system", content: SCOUT_SYSTEM_PROMPT },
            { role: "user", content: request },
        ];
        const collectedSources = [];
        try {
            let completed = false;
            for (let round = 0; round < MAX_SCOUT_ROUNDS; round += 1) {
                const response = await toolCompletion(messages, SCOUT_TOOLS);
                const calls = Array.isArray(response.toolCalls) ? response.toolCalls : [];
                if (calls.length) {
                    const normalizedCalls = calls.map((call, index) => ({
                        ...call,
                        id: call.id || "scout_call_" + round + "_" + index,
                    }));
                    messages.push({
                        role: "assistant",
                        content: response.text || "",
                        tool_calls: normalizedCalls.map((call) => ({
                            id: call.id,
                            type: "function",
                            function: { name: call.name, arguments: JSON.stringify(call.arguments || {}) },
                        })),
                    });
                    for (const call of normalizedCalls) {
                        const result = await executeScoutTool(call.name, call.arguments || {});
                        if (call.name === "web_search" && Array.isArray(result)) collectedSources.push(...result);
                        messages.push({
                            role: "tool",
                            tool_call_id: call.id,
                            name: call.name,
                            content: JSON.stringify(result).slice(0, 12000),
                        });
                    }
                    continue;
                }
                const parsed = parseScoutReply(response.text);
                if (parsed.type === "tool_call") {
                    const result = await executeScoutTool(parsed.tool, parsed.arguments || {});
                    if (parsed.tool === "web_search" && Array.isArray(result)) collectedSources.push(...result);
                    messages.push({ role: "assistant", content: response.text || "" });
                    messages.push({ role: "tool", tool_call_id: "scout_text_call_" + round, name: parsed.tool, content: JSON.stringify(result).slice(0, 12000) });
                    continue;
                }
                setAnswer(parsed.answer || response.text || "Scout returned no answer.");
                setRecommendedIds(Array.isArray(parsed.providerIds) ? parsed.providerIds.filter((id) => !!catalogEntry(id)) : []);
                completed = true;
                break;
            }
            setSources(collectedSources.filter((item) => item && /^https?:\/\//i.test(String(item.url || ""))).slice(0, 12));
            if (!completed) setError("Scout reached its research round limit. Narrow the question and try again.");
        } catch (cause) {
            setError(cause?.message || "Scout could not complete this research request.");
            setSources(collectedSources.filter((item) => item && /^https?:\/\//i.test(String(item.url || ""))).slice(0, 12));
        } finally {
            setBusy(false);
        }
    };

    const addProvider = async (entry) => {
        try {
            await onAddProvider(entry);
            setAddedIds((current) => current.includes(entry.id) ? current : [...current, entry.id]);
        } catch (cause) {
            setError(cause?.message || "Trust5 could not add this provider.");
        }
    };

    return (
        <section className="trust5-card trust5-scout-panel">
            <div className="trust5-section-heading">
                <div>
                    <h2>Scout · provider research</h2>
                    <p>Scout uses your active Trust5 model to research providers, check public documentation and compare free-tier candidates. It never searches for or imports leaked API keys.</p>
                </div>
                <span className="trust5-scout-model">{hasActiveModel ? "Model · " + activeModelName : "Choose a model first"}</span>
            </div>

            <div className="trust5-scout-research">
                <label htmlFor="trust5-scout-prompt">What should Scout investigate?</label>
                <textarea id="trust5-scout-prompt" rows={3} maxLength={1800} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Compare free API providers for coding, vision or research..." />
                <button type="button" disabled={busy || !hasActiveModel} onClick={askScout}>{busy ? "Researching providers…" : "Ask Scout to research"}</button>
            </div>

            {error && <p className="trust5-scout-error" role="alert">{error}</p>}
            {answer && <div className="trust5-scout-answer"><h3>Scout's findings</h3><p>{answer}</p>{recommendedIds.length > 0 && <div className="trust5-scout-recommendations">Recommended catalogue entries: {recommendedIds.map((id) => catalogEntry(id)?.name || id).join(", ")}</div>}</div>}
            {sources.length > 0 && <div className="trust5-scout-sources"><h3>Research sources</h3>{sources.map((source, index) => <div key={source.url + index}><a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a>{source.snippet && <p>{source.snippet}</p>}</div>)}</div>}

            <div className="trust5-scout-catalog">
                <div className="trust5-scout-catalog-heading">
                    <div><h3>Provider catalogue</h3><p>Browse candidates and add one to Model Manager. A catalogue tag is not proof of a live free tier.</p></div>
                    <label className="trust5-scout-toggle"><input type="checkbox" checked={freeOnly} onChange={(event) => setFreeOnly(event.target.checked)} /> Free-tier and local candidates</label>
                </div>
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search providers, models, tags or endpoints…" aria-label="Search provider catalogue" />
                <div className="trust5-scout-provider-list">
                    {providers.map((entry) => (
                        <article className={recommendedIds.includes(entry.id) ? "trust5-scout-provider recommended" : "trust5-scout-provider"} key={entry.id}>
                            <div className="trust5-scout-provider-head"><strong>{entry.name}</strong><span>{entry.tags.join(" · ")}</span></div>
                            <p>{entry.note}</p>
                            <small>{entry.baseUrl}</small>
                            <div className="trust5-scout-provider-actions">
                                {entry.keyUrl && <a href={entry.keyUrl} target="_blank" rel="noreferrer">Official signup / key</a>}
                                <button type="button" onClick={() => addProvider(entry)} disabled={addedIds.includes(entry.id)}>{addedIds.includes(entry.id) ? "Added to models" : "Add to Model Manager"}</button>
                            </div>
                        </article>
                    ))}
                    {providers.length === 0 && <p className="trust5-scout-empty">No catalogue entries match that search. Try a broader provider name or turn off the free/local filter.</p>}
                </div>
            </div>

            <div className="trust5-scout-directory">
                <div className="trust5-scout-catalog-heading">
                    <div><h3>Free API Directory · {directoryCount()} services</h3><p>Public API discovery across AI, weather, maps, finance, data, search, media and infrastructure. Entries are candidates, not live verification.</p></div>
                </div>
                <input type="search" value={directoryQuery} onChange={(event) => setDirectoryQuery(event.target.value)} placeholder="Search free APIs — weather, geocoding, finance, image, database…" aria-label="Search Free API Directory" />
                <div className="trust5-scout-directory-list">
                    {directoryEntries.map((entry) => (
                        <article className="trust5-scout-directory-entry" key={entry.id}>
                            <div className="trust5-scout-provider-head"><strong>{entry.name}</strong><span>{entry.category} · {entry.keyless ? "keyless candidate" : "key required"}</span></div>
                            <p>{entry.freeWhat}</p>
                            <small>{entry.api}</small>
                            {entry.signupUrl && <a href={entry.signupUrl} target="_blank" rel="noreferrer">Official access / documentation</a>}
                        </article>
                    ))}
                    {directoryEntries.length === 0 && <p className="trust5-scout-empty">No directory entries match that search.</p>}
                </div>
            </div>
        </section>
    );
}
