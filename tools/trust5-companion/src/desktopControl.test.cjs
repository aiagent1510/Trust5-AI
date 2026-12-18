const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createDesktopController, normalizeAction, buildPowerShellCommand, executePowerShellAction } = require("./desktopControl");

test("desktop input validates text, keys and coordinates", () => {
    assert.equal(normalizeAction({ action: "key", key: "CTRL_S" }).key, "^s");
    assert.equal(normalizeAction({ action: "type_text", text: "Hello" }).text, "Hello");
    assert.throws(() => normalizeAction({ action: "key", key: "POWERSHELL" }), /approved key list/);
    assert.throws(() => normalizeAction({ action: "type_text", text: "x".repeat(2001) }), /2,000/);
    assert.throws(() => normalizeAction({ action: "click", x: -1, y: 0 }), /coordinates/);
});

test("desktop control requires an explicit bounded session and stop disables future actions", async () => {
    const actions = [];
    const desktop = createDesktopController({
        platform: "win32",
        executeAction: async (action) => { actions.push(action); return { success: true }; }
    });
    await assert.rejects(() => desktop.perform({ action: "key", key: "ENTER" }), /Start a visible/);
    const started = desktop.start(6000000);
    assert.equal(started.active, true);
    assert.ok(started.remainingMs <= 600000);
    await desktop.perform({ action: "key", key: "ENTER" });
    desktop.stop();
    await assert.rejects(() => desktop.perform({ action: "key", key: "ENTER" }), /Start a visible/);
    assert.equal(actions.length, 1);
});

test("desktop control cannot start on non-Windows platforms", () => {
    const desktop = createDesktopController({ platform: "linux" });
    assert.throws(() => desktop.start(), /only on Windows/);
});

test("PowerShell actions are encoded and do not interpolate untrusted text as script", () => {
    const encoded = buildPowerShellCommand({ action: "type_text", text: "x'; Remove-Item *; '" });
    const decoded = Buffer.from(encoded, "base64").toString("utf16le");
    assert.match(decoded, /FromBase64String/);
    assert.doesNotMatch(decoded, /Remove-Item/);
});

test("desktop screenshot is an explicit session action", async () => {
    const actions = [];
    const desktop = createDesktopController({
        platform: "win32",
        executeAction: async (action) => { actions.push(action); return { success: true, screenshotBase64: "aGVsbG8=" }; }
    });
    desktop.start();
    const result = await desktop.perform({ action: "screenshot" });
    assert.equal(actions[0].action, "screenshot");
    assert.equal(result.screenshotBase64, "aGVsbG8=");
});

test("PowerShell screenshot output is returned as an image payload", async () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const promise = executePowerShellAction({ action: "screenshot" }, {
        platform: "win32",
        spawn: (_exe, args, options) => {
            assert.equal(options.shell, false);
            const decoded = Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
            assert.match(decoded, /CopyFromScreen/);
    assert.match(decoded, /System.Drawing.Bitmap\]::new/);
    assert.match(decoded, /foreach \(\$char/);
            process.nextTick(() => {
                child.stdout.emit("data", "TRUST5_SCREENSHOT:aGVsbG8=\\n");
                child.emit("close", 0);
            });
            return child;
        }
    });
    const result = await promise;
    assert.equal(result.screenshotBase64, "aGVsbG8=");
});
