const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { shouldOpenSettingsOnInstall } = require("../src/utils/installOnboarding.cjs");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));

test("settings open once after a fresh install only", () => {
    assert.equal(shouldOpenSettingsOnInstall({ reason: "install" }), true);
    assert.equal(shouldOpenSettingsOnInstall({ reason: "update" }), false);
    assert.equal(shouldOpenSettingsOnInstall({ reason: "chrome_update" }), false);
    assert.equal(shouldOpenSettingsOnInstall(null), false);
    assert.equal(shouldOpenSettingsOnInstall(undefined), false);
});

test("store manifest keeps the small permission set and a keyboard shortcut", () => {
    assert.equal(manifest.manifest_version, 3);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.ok(manifest.description.length > 0 && manifest.description.length <= 132, "store description limit is 132 characters");
    assert.equal(manifest.host_permissions, undefined);
    assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
    assert.equal(manifest.commands._execute_action.suggested_key.default, "Alt+Shift+T");
    assert.equal(manifest.action.default_title, "Open Trust5");
    assert.ok(Number(manifest.minimum_chrome_version) >= 116, "sidePanel.open needs Chrome 116");
    for (const permission of ["storage", "sidePanel", "debugger", "activeTab", "tabs", "scripting", "alarms", "downloads"]) {
        assert.ok(manifest.permissions.includes(permission), "missing permission " + permission);
    }
});
