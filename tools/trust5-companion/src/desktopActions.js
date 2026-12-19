"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");

const ACTIONS = {
    "desktop.open_url": {
        description: "Open an http or https web address in the default browser.",
        confirmation: true,
    },
    "desktop.open_app": {
        description: "Open an allowed Windows app: notepad, calculator, paint or explorer.",
        confirmation: true,
        apps: ["notepad", "calculator", "paint", "explorer"],
    },
    "desktop.open_folder": {
        description: "Open a named user folder: documents, downloads or desktop.",
        confirmation: true,
        folders: ["documents", "downloads", "desktop"],
    },
    "desktop.list_windows": {
        description: "List visible top-level Windows titles and process IDs. Read-only.",
        confirmation: false,
        readOnly: true,
    },
    "desktop.focus_window": {
        description: "Bring an open window to the front by its numeric process ID.",
        confirmation: true,
    },
    "desktop.lock_screen": {
        description: "Lock the current Windows user session.",
        confirmation: true,
    },
};

const MAX_PLAN_STEPS = 3;

const APP_EXECUTABLES = {
    notepad: "notepad.exe",
    calculator: "calc.exe",
    paint: "mspaint.exe",
    explorer: "explorer.exe",
};

const FOLDER_NAMES = {
    documents: "Documents",
    downloads: "Downloads",
    desktop: "Desktop",
};

const WINDOWS_WINDOW_SCRIPT = [
    "$ErrorActionPreference='Stop'",
    "$items=@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Sort-Object ProcessName | ForEach-Object { [pscustomobject]@{ pid=[int]$_.Id; process=$_.ProcessName; title=[string]$_.MainWindowTitle } })",
    "$items | ConvertTo-Json -Compress -Depth 3",
].join("; ");

function validationError(message) {
    const error = new Error(message);
    error.code = "VALIDATION_ERROR";
    return error;
}

function windowsOnlyError() {
    const error = new Error("Desktop actions are available only on Windows.");
    error.code = "WINDOWS_ONLY";
    return error;
}

function validateUrl(value) {
    if (typeof value !== "string" || !value.trim() || value.length > 2048) {
        throw validationError("A desktop URL action needs a valid http or https address.");
    }
    if (/[\u0000-\u0020\u007f"'<>]/.test(value)) {
        throw validationError("The desktop URL contains characters that are not allowed.");
    }
    let parsed;
    try { parsed = new URL(value); } catch (_) { throw validationError("The desktop URL is not valid."); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw validationError("Desktop URL actions allow only credential-free http or https addresses.");
    }
    return parsed.href;
}

function validateAction(input, options = {}) {
    const requireConfirmation = options.requireConfirmation !== false;
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw validationError("Desktop action must be a JSON object.");
    }
    const definition = ACTIONS[input.type];
    if (!definition) throw validationError("Unsupported desktop action type.");
    const action = { type: input.type };
    if (input.type === "desktop.open_url") action.url = validateUrl(input.url);
    if (input.type === "desktop.open_app") {
        if (typeof input.app !== "string" || !definition.apps.includes(input.app)) {
            throw validationError("Choose one of the allowed desktop apps: " + definition.apps.join(", ") + ".");
        }
        action.app = input.app;
    }
    if (input.type === "desktop.open_folder") {
        if (typeof input.folder !== "string" || !definition.folders.includes(input.folder)) {
            throw validationError("Choose one of the allowed user folders: " + definition.folders.join(", ") + ".");
        }
        action.folder = input.folder;
    }
    if (input.type === "desktop.focus_window") {
        if (!Number.isInteger(input.pid) || input.pid <= 0 || input.pid > 2147483647) {
            throw validationError("Focus window needs a positive numeric process ID from List windows.");
        }
        action.pid = input.pid;
    }
    if (requireConfirmation && definition.confirmation && input.confirmed !== true) {
        throw validationError("This desktop action needs explicit user confirmation (confirmed: true).");
    }
    if (definition.confirmation) action.confirmed = true;
    return action;
}

// Validate an ordered plan of 1 to MAX_PLAN_STEPS confirmed allowlisted
// actions. Each step uses the same allowlist and confirmation rules.
function validatePlan(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) || !Array.isArray(input.steps)) {
        throw validationError("A desktop action plan must be an object with a steps array.");
    }
    if (input.steps.length < 1 || input.steps.length > MAX_PLAN_STEPS) {
        throw validationError("A desktop action plan needs 1 to " + MAX_PLAN_STEPS + " steps.");
    }
    return { steps: input.steps.map((step) => validateAction(step)) };
}

function defaultRunCommand(command, args, options = {}) {
    if (options.detached) {
        return new Promise((resolve, reject) => {
            try {
                const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
                child.on("error", reject);
                child.unref();
                resolve({ stdout: "", stderr: "" });
            } catch (error) {
                reject(error);
            }
        });
    }
    return new Promise((resolve, reject) => {
        execFile(command, args, {
            timeout: options.timeout || 8000,
            maxBuffer: 128 * 1024,
            windowsHide: true,
            encoding: "utf8",
        }, (error, stdout, stderr) => {
            if (error) {
                const detail = String(stderr || error.message || "").trim().slice(0, 500);
                reject(new Error("Desktop action failed: " + detail));
                return;
            }
            resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
        });
    });
}

function encodedPowerShell(script) {
    return Buffer.from(script, "utf16le").toString("base64");
}

function createDesktopActions(options = {}) {
    const platform = options.platform || process.platform;
    const homedir = options.homedir || os.homedir;
    const runCommand = options.runCommand || defaultRunCommand;
    const dataDir = options.dataDir || process.env.TRUST5_DATA_DIR || path.join(os.homedir(), ".trust5-companion");

    async function audit(action, outcome) {
        try {
            await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
            const entry = { at: new Date().toISOString(), type: action.type, outcome };
            await fs.appendFile(path.join(dataDir, "desktop-actions.log"), JSON.stringify(entry) + "\n", { mode: 0o600 });
        } catch (_) { /* Local audit failure must not run or retry an action. */ }
    }


    async function executeOne(action) {
        let result;
        try {
            if (action.type === "desktop.open_url") {
                await runCommand("rundll32.exe", ["url.dll,FileProtocolHandler", action.url], { detached: true });
                result = { type: action.type, opened: true, url: action.url };
            } else if (action.type === "desktop.open_app") {
                await runCommand(APP_EXECUTABLES[action.app], [], { detached: true });
                result = { type: action.type, launched: true, app: action.app };
            } else if (action.type === "desktop.open_folder") {
                const folderPath = path.join(homedir(), FOLDER_NAMES[action.folder]);
                await runCommand("explorer.exe", [folderPath], { detached: true });
                result = { type: action.type, opened: true, folder: action.folder };
            } else if (action.type === "desktop.list_windows") {
                const { stdout } = await runCommand("powershell.exe", [
                    "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedPowerShell(WINDOWS_WINDOW_SCRIPT),
                ], { timeout: 8000 });
                let parsed;
                try { parsed = JSON.parse(String(stdout || "").trim() || "[]"); } catch (_) {
                    throw new Error("Windows returned an invalid window list.");
                }
                const windows = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []).map((item) => ({
                    pid: Number(item.pid), process: String(item.process || ""), title: String(item.title || "").slice(0, 300),
                })).filter((item) => Number.isInteger(item.pid) && item.pid > 0);
                result = { type: action.type, windows };
            } else if (action.type === "desktop.focus_window") {
                const script = "$ErrorActionPreference='Stop'; $shell=New-Object -ComObject WScript.Shell; if(-not $shell.AppActivate(" + action.pid + ")){ throw 'No matching window was found.' }";
                await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedPowerShell(script)], { timeout: 8000 });
                result = { type: action.type, focused: true, pid: action.pid };
            } else if (action.type === "desktop.lock_screen") {
                await runCommand("rundll32.exe", ["user32.dll,LockWorkStation"], { detached: true });
                result = { type: action.type, locked: true };
            }
            await audit(action, "completed");
            return result;
        } catch (error) {
            await audit(action, "failed");
            throw error;
        }
    }

    async function execute(input) {
        if (platform !== "win32") throw windowsOnlyError();
        if (input && typeof input === "object" && Array.isArray(input.steps)) {
            const plan = validatePlan(input);
            const results = [];
            for (const step of plan.steps) {
                // Execute in order and stop at the first failure. Every step
                // has already passed the allowlist and explicit-confirmation check.
                results.push(await executeOne(step));
            }
            return { steps: results, completed: results.length, total: plan.steps.length };
        }
        return executeOne(validateAction(input));
    }

    function catalog() {
        return Object.entries(ACTIONS).map(([type, definition]) => ({
            type,
            description: definition.description,
            confirmation: !!definition.confirmation,
            readOnly: !!definition.readOnly,
            ...(definition.apps ? { apps: [...definition.apps] } : {}),
            ...(definition.folders ? { folders: [...definition.folders] } : {}),
        }));
    }

    return { execute, catalog };
}

module.exports = {
    ACTIONS,
    APP_EXECUTABLES,
    FOLDER_NAMES,
    MAX_PLAN_STEPS,
    WINDOWS_WINDOW_SCRIPT,
    validateAction,
    validatePlan,
    validateUrl,
    createDesktopActions,
};
