const test = require("node:test");
const assert = require("node:assert/strict");
const { createWebDataBridge, validateUrl, normalizeFields, normalizeOpArgs, isPublicAddress, installedVersion, MAX_CHARS } = require("./webData.cjs");

const PUBLIC_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];

function fakeLibrary(overrides = {}) {
    const calls = [];
    const lib = {
        listSites: () => ["google-maps", "broken-site"],
        loadSite: (name) => {
            if (name === "broken-site") throw new Error("bad spec");
            return { site: { name } };
        },
        matchUrl: () => [{ site: "google-maps", op: "searchPlaces", description: "Search places", args: { query: "ramen in vancouver" } }],
        call: async (site, op, args, opts) => {
            calls.push({ site, op, args, opts });
            return { ok: true, class: "ok", tier: 1, ms: 42, data: [{ name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025 }] };
        },
        ...overrides,
    };
    return { lib, calls };
}

test("web data: fields are cleaned, de-duplicated and restricted", () => {
    assert.deepEqual(normalizeFields("name, rating,reviews,name"), ["name", "rating", "reviews"]);
    assert.deepEqual(normalizeFields(["name", "", "name=details.title"]), ["name", "name=details.title"]);
    assert.deepEqual(normalizeFields("  "), []);
    assert.deepEqual(normalizeFields(undefined), []);
    assert.throws(() => normalizeFields("name,rating reviews"), /not allowed/);
    assert.throws(() => normalizeFields("name~regex"), /not allowed/);
    assert.throws(() => normalizeFields(Array.from({ length: 17 }, (_, i) => "f" + i)), /16 fields or fewer/);
});

test("web data: only full public http(s) addresses pass validation", () => {
    assert.equal(validateUrl("https://www.google.com/maps/search/ramen+in+vancouver").hostname, "www.google.com");
    assert.equal(validateUrl(" http://example.com/page ").pathname, "/page");
    assert.throws(() => validateUrl(""), /Enter a website address/);
    assert.throws(() => validateUrl("google.com/maps"), /full web address/);
    assert.throws(() => validateUrl("ftp://example.com/file"), /http and https/);
    assert.throws(() => validateUrl("https://user:pass@example.com/"), /user name or password/);
    assert.throws(() => validateUrl("http://example.com:8080/"), /standard web port/);
    assert.throws(() => validateUrl("https://example.com/" + "a".repeat(2100)), /too long/);
});

test("web data: private and reserved addresses are blocked", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.5.4", "192.168.1.9", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "2001:db8::1"]) {
        assert.equal(isPublicAddress(ip), false, ip);
    }
    for (const ip of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "2606:4700:4700::1111"]) {
        assert.equal(isPublicAddress(ip), true, ip);
    }
});

test("web data: a supported page address becomes a tier-1 read-only call", async () => {
    const { lib, calls } = fakeLibrary();
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating,reviews" });
    assert.equal(r.ok, true);
    assert.equal(r.class, "ok");
    assert.equal(r.tier, 1);
    assert.equal(r.rows, 1);
    assert.deepEqual(r.resolved, { site: "google-maps", op: "searchPlaces" });
    assert.deepEqual(r.engine, { name: "api-anything", version: "0.12.0" });
    assert.deepEqual(r.data, [{ name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025 }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].site, "google-maps");
    assert.equal(calls[0].op, "searchPlaces");
    assert.deepEqual(calls[0].args, { query: "ramen in vancouver" });
    assert.deepEqual(calls[0].opts, {
        callOnly: true,
        maxTier: 1,
        allowWrites: false,
        view: { fields: ["name", "rating", "reviews"], maxChars: MAX_CHARS },
    });
});

test("web data: empty fields still cap the answer size", async () => {
    const { lib, calls } = fakeLibrary();
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "" });
    assert.equal(r.ok, true);
    assert.deepEqual(calls[0].opts.view, { maxChars: MAX_CHARS });
    assert.equal(r.rows, 1);
});

test("web data: an unknown address says why and what to do next", async () => {
    const { lib, calls } = fakeLibrary({ matchUrl: () => [] });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://example.com/some/page", fields: "name" });
    assert.equal(r.ok, false);
    assert.equal(r.class, "input");
    assert.equal(r.tier, 0);
    assert.match(r.error, /No built-in site reader/);
    assert.match(r.next, /api-anything learn/);
    assert.equal(calls.length, 0);
});

test("web data: several matching readers ask for a more exact address", async () => {
    const { lib, calls } = fakeLibrary({
        matchUrl: () => [
            { site: "a", op: "one", description: "First", args: {} },
            { site: "b", op: "two", description: "Second", args: {} },
        ],
    });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://www.google.com/maps/search/ramen+in+vancouver" });
    assert.equal(r.ok, false);
    assert.equal(r.class, "input");
    assert.equal(r.candidates.length, 2);
    assert.deepEqual(r.candidates[0], { site: "a", op: "one", description: "First" });
    assert.match(r.next, /more exact/);
    assert.equal(calls.length, 0);
});

test("web data: local and private hosts are refused before any call", async () => {
    const { lib, calls } = fakeLibrary();
    let lookups = 0;
    const bridge = createWebDataBridge({
        library: lib,
        lookup: async () => {
            lookups++;
            return [{ address: "10.0.0.8", family: 4 }];
        },
        version: "0.12.0",
    });
    await assert.rejects(bridge.call({ url: "https://intranet.example.com/data" }), (e) => e.code === "VALIDATION_ERROR" && /private network/.test(e.message));
    await assert.rejects(bridge.call({ url: "http://127.0.0.1:80/admin" }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ url: "http://localhost/admin" }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ url: "http://[::1]/admin" }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ url: "http://printer.local/status" }), (e) => e.code === "VALIDATION_ERROR");
    assert.equal(lookups, 1, "only the domain name needed a DNS lookup");
    assert.equal(calls.length, 0);
});

test("web data: a failed call keeps the site's reason and next step", async () => {
    const { lib } = fakeLibrary({
        call: async () => ({ ok: false, class: "blocked", tier: 1, ms: 80, reason: "Cloudflare challenge page (HTTP 403)", next: "Open the page in a browser to clear the check.", retry: "after_wait" }),
    });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://www.google.com/maps/search/ramen+in+vancouver" });
    assert.equal(r.ok, false);
    assert.equal(r.class, "blocked");
    assert.equal(r.error, "Cloudflare challenge page (HTTP 403)");
    assert.equal(r.next, "Open the page in a browser to clear the check.");
    assert.equal(r.retry, "after_wait");
    assert.deepEqual(r.resolved, { site: "google-maps", op: "searchPlaces" });
    assert.equal(r.data, undefined);
});

test("web data: a thrown engine error becomes a clear failure", async () => {
    const { lib } = fakeLibrary({ call: async () => { throw new Error("socket closed"); } });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ url: "https://www.google.com/maps/search/ramen+in+vancouver" });
    assert.equal(r.ok, false);
    assert.equal(r.class, "error");
    assert.match(r.error, /socket closed/);
    assert.match(r.next, /Try again/);
});

test("web data: health reports the engine version and bundled site count", async () => {
    const { lib } = fakeLibrary();
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const h = await bridge.health();
    assert.deepEqual(h, { available: true, version: "0.12.0", endpoint: "/v1/web/call", sites: 1 });
    assert.equal(installedVersion(), "0.12.0");
});

test("web data: operation arguments are cleaned and restricted", () => {
    assert.deepEqual(normalizeOpArgs(undefined), {});
    assert.deepEqual(normalizeOpArgs({ query: "sqlite", page: 1, limit: 20, fresh: true, skip: null }), { query: "sqlite", page: 1, limit: 20, fresh: true });
    assert.throws(() => normalizeOpArgs(["sqlite"]), /JSON object/);
    assert.throws(() => normalizeOpArgs({ "bad key": "x" }), /not allowed/);
    assert.throws(() => normalizeOpArgs({ query: { a: 1 } }), /must be text/);
    assert.throws(() => normalizeOpArgs({ query: "a".repeat(501) }), /too long/);
    assert.throws(() => normalizeOpArgs(Object.fromEntries(Array.from({ length: 17 }, (_, i) => ["k" + i, "v"]))), /16 arguments or fewer/);
});

test("web data: a bundled site and operation can be called directly with arguments", async () => {
    const { lib, calls } = fakeLibrary({
        loadSite: (name) => {
            if (name === "hacker-news") {
                return {
                    site: {
                        name,
                        operations: [
                            { name: "search", readOnly: true },
                            { name: "submit", readOnly: false },
                            { name: "unmarked" },
                        ],
                    },
                };
            }
            if (name === "google-maps") return { site: { name } };
            return null;
        },
    });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const r = await bridge.call({ site: "hacker-news", op: "search", args: { query: "sqlite", page: 1 }, fields: "title,url" });
    assert.equal(r.ok, true);
    assert.equal(r.tier, 1);
    assert.deepEqual(r.resolved, { site: "hacker-news", op: "search" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].site, "hacker-news");
    assert.equal(calls[0].op, "search");
    assert.deepEqual(calls[0].args, { query: "sqlite", page: 1 });
    assert.deepEqual(calls[0].opts, {
        callOnly: true,
        maxTier: 1,
        allowWrites: false,
        view: { fields: ["title", "url"], maxChars: MAX_CHARS },
    });

    const noOp = await bridge.call({ site: "hacker-news", op: "nope" });
    assert.equal(noOp.ok, false);
    assert.equal(noOp.class, "input");
    assert.match(noOp.error, /No operation named "nope"/);
    assert.match(noOp.next, /api-anything ops hacker-news/);

    const noSite = await bridge.call({ site: "no-such-site", op: "search" });
    assert.equal(noSite.ok, false);
    assert.equal(noSite.class, "input");
    assert.match(noSite.error, /No bundled site named "no-such-site"/);
    assert.match(noSite.next, /api-anything sites/);

    const write = await bridge.call({ site: "hacker-news", op: "submit" });
    assert.equal(write.ok, false);
    assert.equal(write.class, "input");
    assert.match(write.error, /not a read-only operation/);
    assert.match(write.next, /read-only/);
    const unmarked = await bridge.call({ site: "hacker-news", op: "unmarked" });
    assert.equal(unmarked.ok, false, "an operation without readOnly: true is refused");
    assert.match(unmarked.error, /not a read-only operation/);
    assert.equal(calls.length, 1, "failed lookups and writes never reach the network");

    await assert.rejects(bridge.call({ site: "hacker-news", op: "search", url: "https://example.com/" }), (e) => e.code === "VALIDATION_ERROR" && /not both/.test(e.message));
    await assert.rejects(bridge.call({}), (e) => e.code === "VALIDATION_ERROR" && /site and operation/.test(e.message));
    await assert.rejects(bridge.call({ site: "Bad Site!", op: "search" }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ site: "hacker-news", op: "bad op" }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ site: "hacker-news", op: "search", args: ["x"] }), (e) => e.code === "VALIDATION_ERROR");
    await assert.rejects(bridge.call({ site: "hacker-news", op: "search", args: { "bad key": "x" } }), (e) => e.code === "VALIDATION_ERROR");
});

test("web data: the bundled site list is read once and reused by health checks", async () => {
    let reads = 0;
    const { lib } = fakeLibrary({
        listSites: () => ["one", "two"],
        loadSite: (name) => {
            reads++;
            return { site: { name } };
        },
    });
    const bridge = createWebDataBridge({ library: lib, lookup: PUBLIC_LOOKUP, version: "0.12.0" });
    const first = await bridge.health();
    const second = await bridge.health();
    assert.equal(first.sites, 2);
    assert.equal(second.sites, 2);
    assert.equal(reads, 2, "the two site specs are loaded once, not once per health check");
});
