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

test("UI Automation exposes bounded inspection and exact low-risk controls only", () => {
    const tree = normalizeAction({ action: "uia_tree" });
    assert.equal(tree.action, "uia_tree");
    const invoke = normalizeAction({ action: "uia_invoke", name: "Settings", controlType: "Button", pattern: "invoke" });
    assert.equal(invoke.name, "Settings");
    assert.equal(invoke.pattern, "invoke");
    assert.throws(() => normalizeAction({ action: "uia_invoke", name: "Pay now", controlType: "Button", pattern: "invoke" }), /consequential action/);
    assert.throws(() => normalizeAction({ action: "uia_invoke", name: "Payment method", controlType: "Button", pattern: "invoke" }), /consequential action/);
    assert.throws(() => normalizeAction({ action: "uia_invoke", name: "Settings", controlType: "Button", pattern: "toggle" }), /not supported/);
    assert.throws(() => normalizeAction({ action: "uia_invoke", name: "Settings", controlType: "Button", pattern: "invoke", automationId: "deleteButton" }), /consequential action/);
});

test("UI Automation PowerShell is encoded and omits text field values", () => {
    const encoded = buildPowerShellCommand({ action: "uia_tree" });
    const decoded = Buffer.from(encoded, "base64").toString("utf16le");
    assert.match(decoded, /UIAutomationClient/);
    assert.match(decoded, /TRUST5_UI_TREE/);
    assert.match(decoded, /ControlType.Button/);
    assert.doesNotMatch(decoded, /ControlType.Edit/);
    assert.doesNotMatch(decoded, /Current.Value/);
});

test("UI Automation tree output is parsed as bounded structured data", async () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const promise = executePowerShellAction({ action: "uia_tree" }, {
        platform: "win32",
        spawn: () => {
            process.nextTick(() => {
                child.stdout.emit("data", 'TRUST5_UI_TREE:[{"name":"Settings","controlType":"ControlType.Button"}]\n');
                child.emit("close", 0);
            });
            return child;
        }
    });
    const result = await promise;
    assert.equal(result.success, true);
    assert.equal(result.elements[0].name, "Settings");
});
