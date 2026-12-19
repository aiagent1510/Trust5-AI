const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");

const UPDATE_CLIENT = "../../src/services/update/updateClient.cjs";

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

function freePort() {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

function makeStorage(initial) {
    const data = { ...(initial || {}) };
    return {
        data,
        async get(key) { const out = {}; if (key === null || key === undefined) Object.assign(out, data); else out[key] = data[key]; return out; },
        async set(items) { Object.assign(data, items); },
    };
}

test("checkForUpdates reports a newer release and persists state", async () => {
    const store = makeStorage();
    global.chrome = { storage: { local: store } };
    const port = await freePort();
    global.fetch = async (url) => {
        if (String(url).includes("/repos/aiagent1510/Trust5-AI/releases")) {
            const res = {
                ok: true,
                status: 200,
                statusText: "OK",
                json: async () => [{
                    tag_name: "v0.2.0",
                    body: "test",
                    published_at: "2026-01-01T00:00:00Z",
                    prerelease: false,
                    assets: [{ name: "trust5-ai-assistant-enhanced.zip", browser_download_url: `http://127.0.0.1:${port}/trust5-ai-assistant-enhanced.zip` }],
                }],
            };
            return res;
        }
        return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
    };

    const updateClient = require(UPDATE_CLIENT);
    const result = await updateClient.checkForUpdates();
    assert.equal(result.updateAvailable, true);
    assert.equal(result.latestVersion, "0.2.0");
    assert.equal(result.currentVersion, "0.1.0");
    assert.equal(result.channel, "stable");
    assert.ok(result.downloadUrl.endsWith("/trust5-ai-assistant-enhanced.zip"));
    assert.equal(result.sha256, null, "no published checksum means sha256 is null");
    assert.equal(store.data.update.updateAvailable, true);
    assert.equal(store.data.update.targetVersion, "0.2.0");
    assert.equal(store.data.update.state, "update-available");
});

test("checkForUpdates reports up to date when the running version is newest", async () => {
    const store = makeStorage();
    global.chrome = { storage: { local: store } };
    global.fetch = async (url) => {
        if (String(url).includes("/repos/aiagent1510/Trust5-AI/releases")) {
            return {
                ok: true,
                status: 200,
                statusText: "OK",
                json: async () => [{
                    tag_name: "v0.1.0",
                    body: "current",
                    published_at: "2026-01-01T00:00:00Z",
                    prerelease: false,
                    assets: [],
                }],
            };
        }
        return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
    };
    const updateClient = require(UPDATE_CLIENT);
    const result = await updateClient.checkForUpdates();
    assert.equal(result.updateAvailable, false);
    assert.equal(result.latestVersion, null);
    assert.equal(store.data.update.updateAvailable, false);
});

test("checkForUpdates records errors without throwing", async () => {
    const store = makeStorage();
    global.chrome = { storage: { local: store } };
    global.fetch = async () => { throw new Error("network down"); };
    const updateClient = require(UPDATE_CLIENT);
    const result = await updateClient.checkForUpdates();
    assert.equal(result.updateAvailable, false);
    assert.match(result.error, /network down/);
    assert.equal(store.data.update.state, "error");
    assert.match(store.data.update.error, /network down/);
});

test("downloadVerified rejects a SHA256 mismatch", async () => {
    const zip = Buffer.from("release-payload");
    const port = await freePort();
    global.fetch = async (url) => {
        if (String(url).includes("/repos/aiagent1510/Trust5-AI/releases")) {
            return { ok: true, status: 200, statusText: "OK", json: async () => [] };
        }
        if (String(url).endsWith("/trust5-ai-assistant-enhanced.zip")) {
            return { ok: true, status: 200, statusText: "OK", arrayBuffer: async () => zip };
        }
        return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
    };
    const updateClient = require(UPDATE_CLIENT);
    const result = await updateClient.downloadVerified({ url: `http://127.0.0.1:${port}/trust5-ai-assistant-enhanced.zip`, expectedSha256: "0".repeat(64) });
    assert.equal(result.ok, false);
    assert.match(result.error, /SHA256 mismatch/);
    assert.equal(result.verified, false);
    assert.equal(result.sha256, sha256(zip));
});

test("downloadVerified accepts the correct SHA256 and downloads the blob", async () => {
    const zip = Buffer.from("release-payload");
    const port = await freePort();
    global.fetch = async (url) => {
        if (String(url).endsWith("/trust5-ai-assistant-enhanced.zip")) {
            return { ok: true, status: 200, statusText: "OK", arrayBuffer: async () => zip };
        }
        return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
    };
    const updateClient = require(UPDATE_CLIENT);
    const result = await updateClient.downloadVerified({ url: `http://127.0.0.1:${port}/trust5-ai-assistant-enhanced.zip`, expectedSha256: sha256(zip) });
    assert.equal(result.ok, true);
    assert.equal(result.verified, true);
    assert.equal(result.sha256, sha256(zip));
    assert.equal(result.downloaded, false, "headless: no browser download is triggered");
});

test("sha256Buffer matches the Node digest", async () => {
    const updateClient = require(UPDATE_CLIENT);
    const buffer = Buffer.from("trust5");
    assert.equal(await updateClient.sha256Buffer(buffer), sha256(buffer));
});