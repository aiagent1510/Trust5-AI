const test = require("node:test");
const assert = require("node:assert/strict");
const backupModule = require("../src/services/storage/backup.js");
const backup = backupModule.default || backupModule;
const { CURRENT_VERSION, APP_ID, migrate, deepClone } = backupModule;

test("backup exposes app id and current version", () => {
    assert.equal(APP_ID, "trust5-ai");
    assert.ok(CURRENT_VERSION >= 1);
});

test("migrate upgrades v1 to current and adds containers", () => {
    const v1 = { app: APP_ID, version: 1, data: { local: { foo: 1 }, sync: {} } };
    const out = migrate(v1);
    assert.equal(out.version, CURRENT_VERSION);
    assert.equal(out.data.local.foo, 1);
    assert.ok(out.data.local && typeof out.data.local === "object");
    assert.ok(out.data.sync && typeof out.data.sync === "object");
});

test("migrate fails closed on unknown/older-without-path versions", () => {
    // version 0 treated as 1, should migrate fine
    const out = migrate({ app: APP_ID, version: 0, data: { local: {}, sync: {} } });
    assert.equal(out.version, CURRENT_VERSION);
    // future version must throw
    assert.throws(() => migrate({ app: APP_ID, version: CURRENT_VERSION + 10, data: {} }), /newer than supported/);
});

test("deepClone is independent of the original", () => {
    const original = { a: { b: [1, 2, 3] } };
    const copy = deepClone(original);
    copy.a.b.push(4);
    assert.deepEqual(original.a.b, [1, 2, 3]);
    assert.notEqual(original.a, copy.a);
});

test("importBackup rejects a payload from another app", async () => {
    const res = await backup.importBackup({ app: "some-other-app", version: CURRENT_VERSION, data: { local: {}, sync: {} } });
    assert.equal(res.ok, false);
    assert.ok(/not a Trust5 backup|app id/i.test(res.error));
});

test("importBackup migrates a valid v1 payload and reports success", async () => {
    const payload = {
        app: APP_ID,
        version: 1,
        data: { local: { trust5_test_key: "value" }, sync: {} },
    };
    const res = await backup.importBackup(payload, { mode: "merge" });
    // In this node test there is no chrome.storage, so writes are no-ops but the
    // payload should still validate and migrate successfully.
    assert.equal(res.ok, true);
    assert.equal(res.version, CURRENT_VERSION);
});

test("importBackup rejects non-object payloads", async () => {
    const res = await backup.importBackup(null);
    assert.equal(res.ok, false);
    const res2 = await backup.importBackup("not json");
    assert.equal(res2.ok, false);
});

test("exportBackup shape has app/version/data and is deep-cloneable", async () => {
    // exportBackup reads chrome.storage (absent in node) -> empty containers.
    const exported = await backup.exportBackup();
    assert.equal(exported.app, APP_ID);
    assert.equal(exported.version, CURRENT_VERSION);
    assert.ok(exported.data);
    assert.ok(exported.exportedAt);
    const again = JSON.parse(JSON.stringify(exported));
    assert.equal(again.app, APP_ID);
});