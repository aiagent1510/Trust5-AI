const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");

const TOKEN = "a".repeat(64);
const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

async function withServer(t, options = {}) {
    const server = createServer({
        token: TOKEN,
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
        store: { listTasks: async () => [], addTask: async (task) => task, changeTask: async () => null, stopAll: async () => 0 },
        ...options,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return "http://127.0.0.1:" + server.address().port;
}

function fakeWebData(overrides = {}) {
    const seen = [];
    return {
        seen,
        bridge: {
            call: async (input) => {
                seen.push(input);
                return { ok: true, class: "ok", tier: 1, ms: 55, rows: 1, data: [{ name: "KINTON RAMEN ROBSON" }], resolved: { site: "google-maps", op: "searchPlaces" }, engine: { name: "api-anything", version: "0.12.0" } };
            },
            health: async () => ({ available: true, version: "0.12.0", endpoint: "/v1/web/call", sites: 200 }),
            ...overrides,
        },
    };
}

test("web data route needs the companion token and the extension origin", async (t) => {
    const base = await withServer(t, { webData: fakeWebData().bridge });
    const body = JSON.stringify({ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating" });
    const noToken = await fetch(base + "/v1/web/call", { method: "POST", headers: { "content-type": "application/json" }, body });
    assert.equal(noToken.status, 401);
    const badOrigin = await fetch(base + "/v1/web/call", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, origin: "https://evil.example" }, body });
    assert.equal(badOrigin.status, 403);
    const wrongToken = await fetch(base + "/v1/web/call", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body });
    assert.equal(wrongToken.status, 401);
});

test("web data route forwards url and fields and returns the bridge result", async (t) => {
    const fake = fakeWebData();
    const base = await withServer(t, { webData: fake.bridge });
    const res = await fetch(base + "/v1/web/call", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, origin: EXT_ORIGIN },
        body: JSON.stringify({ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating,reviews" }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), EXT_ORIGIN);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.tier, 1);
    assert.equal(body.rows, 1);
    assert.equal(body.engine.version, "0.12.0");
    assert.deepEqual(fake.seen, [{ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating,reviews" }]);
});

test("web data route rejects bad body types and bridge validation errors with HTTP 400", async (t) => {
    const failing = fakeWebData({
        call: async () => {
            const error = new Error("Only public website addresses can be called. Local and private network addresses are blocked.");
            error.code = "VALIDATION_ERROR";
            throw error;
        },
    }).bridge;
    const base = await withServer(t, { webData: failing });
    const headers = { "content-type": "application/json", authorization: "Bearer " + TOKEN };
    const badUrl = await fetch(base + "/v1/web/call", { method: "POST", headers, body: JSON.stringify({ url: 42 }) });
    assert.equal(badUrl.status, 400);
    const badFields = await fetch(base + "/v1/web/call", { method: "POST", headers, body: JSON.stringify({ url: "https://example.com/", fields: { a: 1 } }) });
    assert.equal(badFields.status, 400);
    const malformed = await fetch(base + "/v1/web/call", { method: "POST", headers, body: "{" });
    assert.equal(malformed.status, 400);
    const refused = await fetch(base + "/v1/web/call", { method: "POST", headers, body: JSON.stringify({ url: "http://127.0.0.1/" }) });
    assert.equal(refused.status, 400);
    const text = await refused.text();
    assert.match(text, /Local and private network addresses are blocked/);
});

test("health advertises the read-only web data capability and engine", async (t) => {
    const base = await withServer(t, { webData: fakeWebData().bridge });
    const res = await fetch(base + "/v1/health");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.capabilities.includes("read-only-web-data-api"));
    assert.deepEqual(body.webData, { available: true, version: "0.12.0", endpoint: "/v1/web/call", sites: 200 });
    const unauthGet = await fetch(base + "/v1/web/call");
    assert.equal(unauthGet.status, 401);
});

test("web data route forwards site, op and args for the second way", async (t) => {
    const fake = fakeWebData();
    const base = await withServer(t, { webData: fake.bridge });
    const res = await fetch(base + "/v1/web/call", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, origin: EXT_ORIGIN },
        body: JSON.stringify({ site: "hacker-news", op: "search", args: { query: "sqlite", page: 1 }, fields: "title,url" }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(fake.seen.length, 1);
    assert.equal(fake.seen[0].site, "hacker-news");
    assert.equal(fake.seen[0].op, "search");
    assert.deepEqual(fake.seen[0].args, { query: "sqlite", page: 1 });
    assert.equal(fake.seen[0].fields, "title,url");
});

test("web data route rejects bad site, op and args types with HTTP 400", async (t) => {
    const base = await withServer(t, { webData: fakeWebData().bridge });
    const headers = { "content-type": "application/json", authorization: "Bearer " + TOKEN };
    for (const payload of [{ site: 42, op: "search" }, { site: "hacker-news", op: 7 }, { site: "hacker-news", op: "search", args: ["x"] }, { site: "hacker-news", op: "search", args: "query=sqlite" }]) {
        const res = await fetch(base + "/v1/web/call", { method: "POST", headers, body: JSON.stringify(payload) });
        assert.equal(res.status, 400, JSON.stringify(payload));
    }
});

test("web data route reports a missing engine as HTTP 503 with a clear message", async (t) => {
    const failing = fakeWebData({
        call: async () => {
            const error = new Error("The api-anything library is not installed in the Trust5 helper. Run Install-Trust5.cmd again.");
            error.code = "ENGINE_MISSING";
            throw error;
        },
    }).bridge;
    const base = await withServer(t, { webData: failing });
    const res = await fetch(base + "/v1/web/call", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
        body: JSON.stringify({ url: "https://www.google.com/maps/search/ramen" }),
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.match(JSON.stringify(body), /api-anything library is not installed/);
    assert.match(JSON.stringify(body), /Install-Trust5\.cmd/);
});
