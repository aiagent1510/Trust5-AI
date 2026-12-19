const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

function waitForListen(child) {
    return new Promise((resolve, reject) => {
        let output = "";
        const timeout = setTimeout(() => reject(new Error("Companion did not start. " + output)), 8000);
        child.stdout.on("data", (chunk) => {
            output += chunk.toString();
            const match = output.match(/listening on 127\.0\.0\.1:(\d+)/);
            if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
        });
        child.once("error", (error) => { clearTimeout(timeout); reject(error); });
        child.once("exit", (code) => { if (code !== null) { clearTimeout(timeout); reject(new Error("Companion exited before ready: " + output)); } });
    });
}

test("companion API enforces bearer auth and exact extension-origin CORS", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-http-"));
    const extensionOrigin = "chrome-extension://testextensionid";
    const workspaceRoot = path.join(directory, "workspace");
    await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, "src", "app.js"), "module.exports = 1;\n");
    const child = spawn(process.execPath, [path.join(__dirname, "companion.cjs")], {
        env: { ...process.env, TRUST5_DATA_DIR: directory, TRUST5_WORKSPACE_ROOT: workspaceRoot, TRUST5_EXTENSION_ORIGIN: extensionOrigin, TRUST5_PORT: "0", TRUST5_OLLAMA_MODEL: "" },
        stdio: ["ignore", "pipe", "pipe"],
    });
    try {
        const port = await waitForListen(child);
        const base = "http://127.0.0.1:" + port;
        const token = (await fs.readFile(path.join(directory, "pairing-token.txt"), "utf8")).trim();
        const unauthorized = await fetch(base + "/health", { headers: { Origin: extensionOrigin } });
        assert.equal(unauthorized.status, 401);
        const forbidden = await fetch(base + "/health", { headers: { Origin: "https://evil.example", Authorization: "Bearer " + token } });
        assert.equal(forbidden.status, 403);
        const preflight = await fetch(base + "/tasks", { method: "OPTIONS", headers: { Origin: extensionOrigin, "Access-Control-Request-Method": "POST" } });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), extensionOrigin);
        assert.match(preflight.headers.get("access-control-allow-methods"), /PUT/);
        const health = await fetch(base + "/health", { headers: { Origin: extensionOrigin, Authorization: "Bearer " + token } });
        assert.equal(health.status, 200);
        assert.equal((await health.json()).ok, true);
        const diagnostics = await fetch(base + "/diagnostics", { headers: { Origin: extensionOrigin, Authorization: "Bearer " + token } });
        assert.equal(diagnostics.status, 200);
        const report = await diagnostics.json();
        assert.equal(report.host.platform, process.platform);
        assert.ok(report.memory.totalBytes > 0);
        assert.match(report.scope, /No files, installed applications, processes, network devices/);
        const created = await fetch(base + "/tasks", { method: "POST", headers: { Origin: extensionOrigin, Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ instruction: "Summarize a local note" }) });
        assert.equal(created.status, 201);
        const task = await created.json();
        const stopped = await fetch(base + "/tasks/" + task.id + "/stop", { method: "POST", headers: { Origin: extensionOrigin, Authorization: "Bearer " + token } });
        assert.equal((await stopped.json()).status, "cancelled");
        const emptyProfile = await fetch(base + "/profile-sync", { headers: { Origin: extensionOrigin, Authorization: "Bearer " + token } });
        assert.equal((await emptyProfile.json()).empty, true);
        const encryptedSnapshot = { version: 1, updatedAt: "2026-12-19T00:00:00.000Z", iv: "abcdefghijklmnop", ciphertext: "YWJjZGVmZ2hpamtsbW5vcA" };
        const storedProfile = await fetch(base + "/profile-sync", { method: "PUT", headers: { Origin: extensionOrigin, Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(encryptedSnapshot) });
        assert.equal(storedProfile.status, 200);
        const restoredProfile = await fetch(base + "/profile-sync", { headers: { Origin: extensionOrigin, Authorization: "Bearer " + token } });
        assert.deepEqual(await restoredProfile.json(), encryptedSnapshot);
        const invalidProfile = await fetch(base + "/profile-sync", { method: "PUT", headers: { Origin: extensionOrigin, Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, iv: "x", ciphertext: "plaintext", updatedAt: "now" }) });
        assert.equal(invalidProfile.status, 400);
        const workspaceHeaders = { Origin: extensionOrigin, Authorization: "Bearer " + token };
        const workspaceStatus = await fetch(base + "/workspace/status", { headers: workspaceHeaders });
        assert.equal(workspaceStatus.status, 200);
        assert.equal((await workspaceStatus.json()).enabled, true);
        const workspaceFiles = await fetch(base + "/workspace/files", { headers: workspaceHeaders });
        assert.deepEqual(await workspaceFiles.json(), ["src/app.js"]);
        const proposalResponse = await fetch(base + "/workspace/proposals", { method: "POST", headers: { ...workspaceHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ path: "src/app.js", content: "module.exports = 2;\n", reason: "Demonstrate approved change" }) });
        assert.equal(proposalResponse.status, 201);
        const proposal = await proposalResponse.json();
        const proposalReview = await fetch(base + "/workspace/proposals/" + proposal.id, { headers: workspaceHeaders });
        assert.match((await proposalReview.json()).proposedContent, /2/);
        assert.match(await fs.readFile(path.join(workspaceRoot, "src", "app.js"), "utf8"), /1/);
        const approved = await fetch(base + "/workspace/proposals/" + proposal.id + "/approve", { method: "POST", headers: workspaceHeaders });
        assert.equal((await approved.json()).status, "approved");
        assert.match(await fs.readFile(path.join(workspaceRoot, "src", "app.js"), "utf8"), /2/);
        const rolledBack = await fetch(base + "/workspace/proposals/" + proposal.id + "/rollback", { method: "POST", headers: workspaceHeaders });
        assert.equal((await rolledBack.json()).status, "rolled-back");
        assert.match(await fs.readFile(path.join(workspaceRoot, "src", "app.js"), "utf8"), /1/);
    } finally {
        if (child.exitCode === null) {
            child.kill();
            await new Promise((resolve) => child.once("exit", resolve));
        }
        await fs.rm(directory, { recursive: true, force: true });
    }
});
