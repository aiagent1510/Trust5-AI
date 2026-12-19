const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");
const TOKEN = "a".repeat(64);
async function withServer(t) {
  const values = new Map();
  const secretVault = {
    list: () => [...values.keys()].sort(),
    get: (name) => values.has(name) ? values.get(name) : null,
    set: (name, value) => { if (!["openai", "gemini", "mcpServerTokens", "profile_openai-compatible_profile-123"].includes(name)) { const e = new Error("Unsupported secret name."); e.code = "VALIDATION_ERROR"; throw e; } values.set(name, value); },
    delete: (name) => values.delete(name),
  };
  const server = createServer({
    token: TOKEN,
    extensionId: "abcdefghijklmnopabcdefghijklmnop",
    secretVault,
    store: { listTasks: async () => [], addTask: async (x) => x, changeTask: async () => null, stopAll: async () => 0 },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}
test("secret vault routes require bearer auth and support save/read/list/delete", async (t) => {
  const base = await withServer(t);
  assert.equal((await fetch(base + "/v1/secrets")).status, 401);
  const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
  const saved = await fetch(base + "/v1/secrets/openai", { method: "PUT", headers, body: JSON.stringify({ value: "sk-test-secret" }) });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { saved: true, name: "openai" });
  const profileSaved = await fetch(base + "/v1/secrets/profile_openai-compatible_profile-123", { method: "PUT", headers, body: JSON.stringify({ value: "profile-key" }) });
  assert.equal(profileSaved.status, 200);
  const profileRead = await fetch(base + "/v1/secrets/profile_openai-compatible_profile-123", { headers });
  assert.equal((await profileRead.json()).value, "profile-key");
  const read = await fetch(base + "/v1/secrets/openai", { headers });
  assert.equal((await read.json()).value, "sk-test-secret");
  assert.deepEqual((await (await fetch(base + "/v1/secrets", { headers })).json()).names, ["openai", "profile_openai-compatible_profile-123"]);
  assert.equal((await fetch(base + "/v1/secrets/openai", { method: "DELETE", headers })).status, 200);
  assert.equal((await fetch(base + "/v1/secrets/openai", { headers })).status, 404);
});
test("secret vault rejects unsupported names and enforces extension origin CORS", async (t) => {
  const base = await withServer(t);
  const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
  const bad = await fetch(base + "/v1/secrets/../../companion-config", { method: "PUT", headers, body: JSON.stringify({ value: "x" }) });
  assert.notEqual(bad.status, 200);
  const denied = await fetch(base + "/v1/secrets/openai", { headers: { ...headers, Origin: "https://evil.example" } });
  assert.equal(denied.status, 403);
  const allowed = await fetch(base + "/v1/secrets/openai", { headers: { ...headers, Origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" } });
  assert.equal(allowed.status, 404);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnopabcdefghijklmnop");
});
