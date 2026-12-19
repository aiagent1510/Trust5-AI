const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { validateAction, validatePlan, createDesktopActions, ACTIONS, MAX_PLAN_STEPS } = require("./desktopActions");

test("desktop actions reject unknown actions, shell text and missing confirmation", () => {
    assert.throws(() => validateAction({ type: "desktop.shell", command: "whoami", confirmed: true }), /Unsupported desktop action/);
    assert.throws(() => validateAction({ type: "desktop.open_url", url: "https://example.com", confirmed: false }), /explicit user confirmation/);
    assert.throws(() => validateAction({ type: "desktop.open_url", url: "file:///C:/Windows/win.ini", confirmed: true }), /http or https/);
    assert.throws(() => validateAction({ type: "desktop.open_url", url: "https://user:pass@example.com", confirmed: true }), /credential-free/);
    assert.throws(() => validateAction({ type: "desktop.open_app", app: "powershell.exe", confirmed: true }), /allowed desktop apps/);
    assert.throws(() => validateAction({ type: "desktop.open_folder", folder: "..\\Windows", confirmed: true }), /allowed user folders/);
    assert.throws(() => validateAction({ type: "desktop.focus_window", pid: "123; Remove-Item C:\\", confirmed: true }), /positive numeric process ID/);
    const ok = validateAction({ type: "desktop.open_url", url: "https://example.com/path?q=1", confirmed: true });
    assert.equal(ok.url, "https://example.com/path?q=1");
    assert.equal(ok.confirmed, true);
    const readOnly = validateAction({ type: "desktop.list_windows" });
    assert.equal(readOnly.type, "desktop.list_windows");
    assert.equal(Object.keys(ACTIONS).length, 6);
});

test("desktop action plans accept 1 to 3 confirmed allowlisted steps and reject anything else", () => {
    const plan = validatePlan({ steps: [
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.open_folder", folder: "documents", confirmed: true },
        { type: "desktop.list_windows" },
    ] });
    assert.equal(plan.steps.length, 3);
    assert.equal(plan.steps[2].type, "desktop.list_windows");
    assert.equal(MAX_PLAN_STEPS, 3);
    assert.throws(() => validatePlan(null), /steps array/);
    assert.throws(() => validatePlan({ steps: [] }), /1 to 3 steps/);
    assert.throws(() => validatePlan({ steps: [
        { type: "desktop.lock_screen", confirmed: true },
        { type: "desktop.lock_screen", confirmed: true },
        { type: "desktop.lock_screen", confirmed: true },
        { type: "desktop.lock_screen", confirmed: true },
    ] }), /1 to 3 steps/);
    assert.throws(() => validatePlan({ steps: [{ type: "desktop.open_app", app: "notepad" }] }), /explicit user confirmation/);
    assert.throws(() => validatePlan({ steps: [{ type: "desktop.shell", command: "calc", confirmed: true }] }), /Unsupported desktop action/);
});

test("desktop action runner uses only fixed commands and records a bounded audit log", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-desktop-"));
    const calls = [];
    const runner = createDesktopActions({
        platform: "win32",
        homedir: () => path.join(dir, "user"),
        dataDir: dir,
        runCommand: async (command, args, options) => {
            calls.push({ command, args, options });
            if (args.includes("-EncodedCommand") && calls.length > 0) {
                const encoded = args[args.indexOf("-EncodedCommand") + 1];
                const script = Buffer.from(encoded, "base64").toString("utf16le");
                if (script.includes("Get-Process")) return { stdout: JSON.stringify([{ pid: 1234, process: "notepad", title: "Untitled" }]), stderr: "" };
                return { stdout: "", stderr: "" };
            }
            return { stdout: "", stderr: "" };
        },
    });
    try {
        const opened = await runner.execute({ type: "desktop.open_url", url: "https://example.com", confirmed: true });
        assert.equal(opened.opened, true);
        assert.equal(calls[0].command, "rundll32.exe");
        assert.deepEqual(calls[0].args, ["url.dll,FileProtocolHandler", "https://example.com/"]);
        assert.equal(calls[0].options.detached, true);
        const app = await runner.execute({ type: "desktop.open_app", app: "notepad", confirmed: true });
        assert.equal(app.launched, true);
        assert.equal(calls[1].command, "notepad.exe");
        const windows = await runner.execute({ type: "desktop.list_windows" });
        assert.equal(windows.windows[0].pid, 1234);
        assert.equal(windows.windows[0].title, "Untitled");
        const audit = await fs.readFile(path.join(dir, "desktop-actions.log"), "utf8");
        const lines = audit.trim().split("\n").map((line) => JSON.parse(line));
        assert.equal(lines.length, 3);
        assert.equal(lines[0].type, "desktop.open_url");
        assert.equal(lines[0].outcome, "completed");
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test("desktop action runner is Windows-only and refuses to run on other platforms", async () => {
    const runner = createDesktopActions({ platform: "linux", runCommand: async () => { throw new Error("must not run"); } });
    await assert.rejects(() => runner.execute({ type: "desktop.lock_screen", confirmed: true }), (error) => error.code === "WINDOWS_ONLY");
});

test("desktop action runner executes a confirmed plan in order and stops at the first failure", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-desktop-plan-"));
    const calls = [];
    const runner = createDesktopActions({
        platform: "win32",
        homedir: () => path.join(dir, "user"),
        dataDir: dir,
        runCommand: async (command, args, options) => {
            calls.push({ command, args, options });
            return { stdout: "[]", stderr: "" };
        },
    });
    try {
        const result = await runner.execute({ steps: [
            { type: "desktop.open_app", app: "notepad", confirmed: true },
            { type: "desktop.open_folder", folder: "documents", confirmed: true },
            { type: "desktop.list_windows" },
        ] });
        assert.equal(result.completed, 3);
        assert.equal(result.total, 3);
        assert.equal(result.steps[0].launched, true);
        assert.equal(result.steps[1].opened, true);
        assert.equal(result.steps[2].windows.length, 0);
        assert.deepEqual(calls.map((call) => call.command), ["notepad.exe", "explorer.exe", "powershell.exe"]);
        const audit = await fs.readFile(path.join(dir, "desktop-actions.log"), "utf8");
        assert.equal(audit.trim().split("\n").length, 3);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
