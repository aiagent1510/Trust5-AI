// Adapted from stablyai/orca's src/shared/concurrency/map-with-concurrency.ts.
// Copyright (c) 2026 Lovecast Inc.; MIT license notice is in THIRD_PARTY_NOTICES.md.
// Bounded scheduling keeps parallel agent fan-out from starting every provider call at once.
function mapWithConcurrency(items, limit, fn) {
    const workerCount = concurrencyWorkerCount(limit, items.length);
    if (items.length <= workerCount) return Promise.all(items.map((item, index) => startWorker(fn, item, index)));
    const results = [];
    let nextIndex = 0;
    return Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await fn(items[index], index);
        }
    })).then(() => results);
}

function mapSettledWithConcurrency(items, limit, fn) {
    return mapWithConcurrency(items, limit, async (item, index) => {
        try { return { status: "fulfilled", value: await fn(item, index) }; }
        catch (reason) { return { status: "rejected", reason }; }
    });
}

function startWorker(fn, item, index) {
    try { return fn(item, index); }
    catch (error) { return Promise.reject(error); }
}

function concurrencyWorkerCount(limit, itemCount) {
    const normalizedLimit = limit === Number.POSITIVE_INFINITY ? itemCount : Number.isFinite(limit) ? Math.floor(limit) : 1;
    return Math.max(1, Math.min(normalizedLimit, itemCount));
}

module.exports = { mapWithConcurrency, mapSettledWithConcurrency };
