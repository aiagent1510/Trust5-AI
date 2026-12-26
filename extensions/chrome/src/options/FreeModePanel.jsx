import React, { useMemo, useState } from "react";
import freeMode from "../services/ai/freeMode.cjs";
import providerCatalog from "../services/ai/providerCatalog.cjs";

const { searchFreeProviders, toCatalogEntry } = freeMode;
const { PROVIDER_CATALOG } = providerCatalog;

export default function FreeModePanel({ onAddProvider = () => {} }) {
    const [query, setQuery] = useState("");
    const [addedIds, setAddedIds] = useState([]);
    const [status, setStatus] = useState("");
    const entries = useMemo(() => searchFreeProviders(query, PROVIDER_CATALOG, { limit: 40 }), [query]);

    const add = async (entry) => {
        try {
            await onAddProvider(toCatalogEntry(entry));
            setAddedIds((current) => current.includes(entry.id) ? current : [...current, entry.id]);
            setStatus((entry.keyless ? "Added " + entry.name + " with no key needed. Choose its model and test it in Models & providers." : "Added " + entry.name + " to Model Manager. Add your own free API key before testing it."));
        } catch (cause) {
            setStatus(cause?.message || "Trust5 could not add this provider.");
        }
    };

    return (
        <section className="trust5-card trust5-free-mode">
            <div className="trust5-section-heading">
                <div>
                    <h2>Free mode · start without a bill</h2>
                    <p>Start keyless with a local model server on this PC, or add a provider with a free tier and your own free key. Free-tier notes are discovery hints, not guarantees: check each provider's current official terms before you rely on it.</p>
                </div>
            </div>

            <label htmlFor="trust5-free-search">Search free providers</label>
            <input id="trust5-free-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search free providers by name, feature or endpoint…" autoComplete="off" />
            <p className="trust5-progress" role="status" aria-live="polite">{status}</p>

            <div className="trust5-scout-provider-list">
                {entries.map((entry) => (
                    <article className={entry.preset ? "trust5-scout-provider recommended" : "trust5-scout-provider"} key={entry.id}>
                        <div className="trust5-scout-provider-head">
                            <strong>{entry.name}</strong>
                            <span>{entry.keyless ? "no key needed" : "free key required"} · {entry.tags.join(" · ")}</span>
                        </div>
                        <p>{entry.freeWhat}</p>
                        <small>{entry.baseUrl}{entry.model ? " · model " + entry.model : ""}</small>
                        <div className="trust5-scout-provider-actions">
                            {entry.keyUrl && <a href={entry.keyUrl} target="_blank" rel="noreferrer">Official signup / key</a>}
                            <button type="button" onClick={() => add(entry)} disabled={addedIds.includes(entry.id)}>{addedIds.includes(entry.id) ? "Added to models" : entry.keyless ? "Start with this (no key)" : "Add to Model Manager"}</button>
                        </div>
                    </article>
                ))}
                {!entries.length && <p className="trust5-scout-empty">No free providers match that search. Try a broader name such as free, local or router.</p>}
            </div>
            <p className="trust5-footnote">Keyless options run on your own PC. Nothing leaves the machine unless you add a cloud provider key yourself.</p>
        </section>
    );
}
