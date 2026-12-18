const test = require("node:test");
const assert = require("node:assert/strict");
const { createSystemScanner } = require("./systemScan");
function fakeOs() {
    return {
        platform: () => "linux", hostname: () => "trust5-test", release: () => "6.0", arch: () => "x64", uptime: () => 99,
        cpus: () => [{ model: "Test CPU" }, { model: "Test CPU" }], totalmem: () => 16000, freemem: () => 8000,
        networkInterfaces: () => ({ eth0: [{ internal: false, family: "IPv4", address: "192.168.1.2", mac: "00:00:00:00:00:01" }] })
    };
}
test("scan returns bounded host inventory without collecting environment secrets", async () => {
    const scanner = createSystemScanner({
        os: fakeOs(), platform: "linux", env: { HOME: "/home/test", SECRET_TOKEN: "must-not-appear" },
        fs: { access: async () => { throw new Error("missing"); } },
        execFile: async (file, args) => ({ stdout: file === "which" && args[0] === "node" ? "/usr/bin/node" : file === "df" ? "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda 1000 200 800 20% /" : "" }),
        fetch: async (url) => ({ ok: url.includes("11434"), status: 200, json: async () => ({ models: [{ name: "gemma4:e4b" }] }) })
    });
    const result = await scanner.scan();
    assert.equal(result.machine.hostname, "trust5-test");
    assert.equal(result.hardware.cpu.logicalCores, 2);
    assert.equal(result.runtimes.find((item) => item.id === "node").available, true);
    assert.equal(result.aiServices.find((item) => item.id === "ollama").models[0], "gemma4:e4b");
    assert.equal(JSON.stringify(result).includes("must-not-appear"), false);
    assert.match(result.scanScope, /No network discovery/);
});
test("scan tolerates unavailable local AI services and missing hardware tools", async () => {
    const scanner = createSystemScanner({
        os: fakeOs(), platform: "linux", env: {}, fs: { access: async () => { throw new Error("missing"); } },
        execFile: async () => { throw new Error("not found"); },
        fetch: async () => { const error = new Error("offline"); error.code = "ECONNREFUSED"; throw error; }
    });
    const result = await scanner.scan();
    assert.equal(result.hardware.gpu.length, 0);
    assert.equal(result.installedApps.length, 0);
    assert.ok(result.aiServices.every((item) => item.available === false));
});
test("scanner only probes fixed loopback model endpoints", async () => {
    const seen = [];
    const scanner = createSystemScanner({
        os: fakeOs(), platform: "linux", env: {}, fs: { access: async () => { throw new Error("missing"); } },
        execFile: async () => { throw new Error("not found"); },
        fetch: async (url) => { seen.push(url); return { ok: false, status: 404, json: async () => ({}) }; }
    });
    await scanner.scan();
    assert.equal(seen.length, 4);
    assert.ok(seen.every((url) => url.startsWith("http://127.0.0.1:")));
});
