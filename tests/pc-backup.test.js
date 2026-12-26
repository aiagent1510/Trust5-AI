// PC backup: rules for what gets saved and restored, the helper HTTP round
// trip against a real local helper, and encryption at rest in the vault.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PC_BACKUP_META_KEY,
  collectExtensionState,
  isStateKey,
  loadStateFromHelper,
  normalizeSavedState,
  restoreChunks,
  saveStateToHelper,
  shouldAutoRestore,
  stateFingerprint,
  stateTooLarge,
} from "../src/common/pc-backup.js";
import { createService } from "../service/server.mjs";

function tmpDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "trust5-pcbackup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SAMPLE = {
  "trust5.config.v1": { providers: [{ id: "p1", apiKey: "sk-secret-value", model: "m" }], activeProvider: "p1" },
  "trust5.sessions.v1": { items: [{ id: "chat1", title: "My chat", updatedAt: 10 }] },
  "trust5.session.v1.chat1": { id: "chat1", messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "hi" }] },
  "trust5.memory.v1": [{ text: "likes tea" }],
  "trust5.activityLog.v1": [{ kind: "task", text: "did a thing" }],
  "trust5.watches.v1": [{ id: "w1", url: "https://example.com" }],
  "trust5.promptHistory.v1": ["hello"],
  "trust5.tasks.v1": [{ id: "t1", prompt: "daily report" }],
  "trust5.workflows.v1": [{ id: "wf1", steps: [] }],
  "trust5.skills.v1": [{ id: "s1" }],
  "trust5.pcBackup.v1": { savedAt: 123, fingerprint: "abc" },
  "trust5.lastAutoBackup.v1": 999,
  scanServiceSettings: { baseUrl: "http://127.0.0.1:47800", token: "not-backed-up" },
  cloudSession: { token: "never-in-backups" },
};

test("isStateKey keeps Trust5 user data and drops pairing tokens and backup bookkeeping", () => {
  assert.equal(isStateKey("trust5.config.v1"), true);
  assert.equal(isStateKey("trust5.session.v1.chat1"), true);
  assert.equal(isStateKey("trust5.pcBackup.v1"), false);
  assert.equal(isStateKey("trust5.lastAutoBackup.v1"), false);
  assert.equal(isStateKey("scanServiceSettings"), false);
  assert.equal(isStateKey("cloudSession"), false);
  assert.equal(isStateKey(""), false);
  assert.equal(isStateKey(null), false);
});

test("collectExtensionState keeps chats, settings, keys, memory and activity", () => {
  const got = collectExtensionState(SAMPLE);
  assert.ok(got.keys >= 10);
  assert.deepEqual(got.data["trust5.session.v1.chat1"].messages, SAMPLE["trust5.session.v1.chat1"].messages);
  assert.equal(got.data["trust5.config.v1"].providers[0].apiKey, "sk-secret-value");
  assert.equal("scanServiceSettings" in got.data, false);
  assert.equal("cloudSession" in got.data, false);
  assert.equal("trust5.pcBackup.v1" in got.data, false);
  assert.equal("trust5.lastAutoBackup.v1" in got.data, false);
  assert.ok(got.bytes > 0);
  assert.deepEqual(normalizeSavedState({ ...SAMPLE, "bad key": 1, "trust5.bad": undefined }), got.data);
});

test("shouldAutoRestore: only when this extension ID has no chats, settings or vault", () => {
  assert.equal(shouldAutoRestore({}), true);
  assert.equal(shouldAutoRestore({ "trust5.pcBackup.v1": { savedAt: 1 }, "trust5.lastAutoBackup.v1": 2 }), true);
  assert.equal(shouldAutoRestore({ [PC_BACKUP_META_KEY]: { savedAt: 1 } }), true);
  assert.equal(shouldAutoRestore({ "trust5.config.v1": {} }), false);
  assert.equal(shouldAutoRestore({ "trust5.sessions.v1": { items: [] } }), false);
  assert.equal(shouldAutoRestore({ "trust5.vault.v1": [] }), false);
  assert.equal(shouldAutoRestore({ "trust5.session.v1.abc": { id: "abc", messages: [] } }), false);
});

test("fingerprint is stable across key order and changes with content; size cap works", () => {
  const a = { "trust5.a": 1, "trust5.b": 2 };
  const b = { "trust5.b": 2, "trust5.a": 1 };
  assert.equal(stateFingerprint(a), stateFingerprint(b));
  assert.notEqual(stateFingerprint(a), stateFingerprint({ "trust5.a": 1, "trust5.b": 3 }));
  assert.equal(stateTooLarge(1024), false);
  assert.equal(stateTooLarge(0), true);
  assert.equal(stateTooLarge(17 * 1024 * 1024), true);
});

test("restoreChunks splits a snapshot into small set() batches that rebuild it", () => {
  const data = {};
  for (let i = 0; i < 60; i++) data[`trust5.k${i}`] = i;
  const chunks = restoreChunks(data, 25);
  assert.deepEqual(chunks.map((c) => Object.keys(c).length), [25, 25, 10]);
  assert.deepEqual(Object.assign({}, ...chunks), data);
  assert.deepEqual(restoreChunks({}, 25), []);
  assert.deepEqual(restoreChunks({ "trust5.one": 1 }, 0), [{ "trust5.one": 1 }]);
});

test("helper /extension-state: save, read back, new helper process keeps it, rejects bad requests", async (t) => {
  const dir = tmpDir(t);
  const boot = async () => {
    const app = createService({ dataDir: dir, token: "tok", autoVault: true });
    await app.enableAutoVault();
    assert.equal(app.vault.locked, false, "auto vault unlocks");
    const info = await app.listen(0);
    return { app, baseUrl: info.url };
  };
  let { app, baseUrl } = await boot();
  t.after(() => app.close().catch(() => {}));
  const api = async (method, path, body, token = "tok") => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };

  // Nothing saved yet.
  const empty = await api("GET", "/extension-state");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { exists: false, savedAt: 0, keys: 0, data: {} });
  // Auth is required.
  assert.equal((await api("GET", "/extension-state", undefined, "wrong")).status, 401);

  // Save the whole extension state through the shared client.
  const data = collectExtensionState(SAMPLE).data;
  const saved = await saveStateToHelper({ baseUrl, token: "tok", data });
  assert.equal(saved.ok, true);
  assert.equal(saved.keys, Object.keys(data).length);
  assert.ok(saved.savedAt > 0);
  assert.ok(saved.bytes > 0);

  // Bad payloads are rejected.
  assert.equal((await api("POST", "/extension-state", { data: [] })).status, 400);
  assert.equal((await api("POST", "/extension-state", { data: { notTrust5: 1 } })).status, 400);

  // Read back through the client: chats, keys, memory and activity are intact.
  const loaded = await loadStateFromHelper({ baseUrl, token: "tok" });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.exists, true);
  assert.equal(loaded.savedAt, saved.savedAt);
  assert.deepEqual(loaded.data, data);
  assert.equal(loaded.data["trust5.session.v1.chat1"].messages[1].content, "hi");
  assert.equal(loaded.data["trust5.config.v1"].providers[0].apiKey, "sk-secret-value");

  // The file on disk is encrypted: the chat text and the API key are not in it.
  const disk = readFileSync(join(dir, "vault.json"), "utf8");
  assert.equal(disk.includes("sk-secret-value"), false, "no API key on disk in plain text");
  assert.equal(disk.includes("hello"), false, "no chat text on disk in plain text");
  assert.equal(disk.includes("likes tea"), false, "no memory on disk in plain text");

  // A restarted helper (an update) still has the snapshot.
  await app.close();
  ({ app, baseUrl } = await boot());
  const again = await loadStateFromHelper({ baseUrl, token: "tok" });
  assert.equal(again.ok, true);
  assert.equal(again.exists, true);
  assert.deepEqual(again.data, data);

  // A vault backup restore keeps the saved extension state.
  const exp = await api("POST", "/backup/export", { passphrase: "long-enough-pass" });
  assert.equal(exp.status, 200);
  const rest = await api("POST", "/backup/restore", { backup: exp.body.backup, passphrase: "long-enough-pass" });
  assert.equal(rest.status, 200);
  const afterRestore = await loadStateFromHelper({ baseUrl, token: "tok" });
  assert.equal(afterRestore.exists, true);
  assert.deepEqual(afterRestore.data, data);
});

test("client reports helper offline and locked-vault errors without throwing", async (t) => {
  const dir = tmpDir(t);
  const app = createService({ dataDir: dir, token: "tok", autoVault: false });
  const info = await app.listen(0);
  t.after(() => app.close().catch(() => {}));
  const locked = await loadStateFromHelper({ baseUrl: info.url, token: "tok" });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /vault|locked/i);

  const offline = await loadStateFromHelper({ baseUrl: "http://127.0.0.1:1", token: "tok" });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /could not reach/i);

  const noCreds = await saveStateToHelper({ baseUrl: "", token: "", data: { "trust5.config.v1": {} } });
  assert.equal(noCreds.ok, false);
  assert.match(noCreds.error, /not connected/i);
});
