const test = require("node:test");
const assert = require("node:assert/strict");
const { collectHostDiagnostics, sampleCpuUsage } = require("./hostDiagnostics.cjs");

test("CPU sampler computes a bounded usage percentage from interval deltas", async () => {
    const snapshots = [
        [{ times: { user: 20, sys: 10, idle: 70 } }],
        [{ times: { user: 50, sys: 20, idle: 80 } }],
    ];
    const cpu = await sampleCpuUsage({ cpus: () => snapshots.shift() }, async () => {}, 1);
    assert.equal(cpu, 80);
});

test("host diagnostics report coarse resource metrics without enumerating identifiers", async () => {
    const report = await collectHostDiagnostics({
        osModule: { totalmem: () => 16 * 1024 ** 3, freemem: () => 1024 ** 3, cpus: () => [{}, {}, {}, {}], uptime: () => 7200, platform: () => "win32", release: () => "10", arch: () => "x64", homedir: () => "C:\\Users\\private" },
        fsModule: { statfs: async (root) => { assert.equal(root, "C:\\Users\\private"); return { bsize: 1024, blocks: 1000, bavail: 50 }; } },
        now: () => 0,
        fetchImpl: async () => ({ ok: true, json: async () => ({ version: "0.6.8" }) }),
    });
    assert.equal(report.collectedAt, "1970-01-01T00:00:00.000Z");
    assert.deepEqual(report.host, { platform: "win32", release: "10", architecture: "x64", logicalCores: 4, cpuUsagePercent: null, uptimeSeconds: 7200 });
    assert.equal(report.memory.availablePercent, 6);
    assert.equal(report.disk.availableBytes, 51200);
    assert.deepEqual(report.localModelServer, { configured: true, reachable: true, version: "0.6.8" });
    assert.equal(report.recommendations.length, 2);
    assert.doesNotMatch(JSON.stringify(report), /private|C:\\\\Users/);
});

test("host diagnostics tolerate unavailable disk details and missing metrics", async () => {
    const report = await collectHostDiagnostics({
        osModule: { totalmem: () => 0, freemem: () => 0, cpus: () => [], uptime: () => 0, platform: () => "unknown", release: () => "", arch: () => "", homedir: () => "/" },
        fsModule: { statfs: async () => { throw new Error("denied"); } },
        ollamaUrl: "https://example.com",
    });
    assert.equal(report.disk, null);
    assert.equal(report.memory.availablePercent, null);
    assert.deepEqual(report.localModelServer, { configured: false, reachable: false });
    assert.deepEqual(report.recommendations, []);
});
