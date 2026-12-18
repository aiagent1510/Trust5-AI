"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SAFE_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".json", ".yaml", ".yml", ".toml", ".ini", ".csv", ".tsv", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".ps1", ".bat", ".cmd", ".html", ".css", ".scss", ".xml", ".sql", ".sh", ".log", ".gitignore", ".env.example"]);
const BLOCKED_NAMES = new Set([".env", ".env.local", ".env.production", "id_rsa", "id_ed25519", "credentials", "secrets", "token", "tokens"]);
const MAX_FILE_BYTES = 1024 * 1024;
const APPS = Object.freeze({
    notepad: "notepad.exe",
    calculator: "calc.exe",
    explorer: "explorer.exe",
    paint: "mspaint.exe",
    chrome: "chrome.exe",
    edge: "msedge.exe",
    vscode: "code.exe",
});

function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function configuredRoots(options = {}) {
    if (Array.isArray(options.roots)) return options.roots.map(String).filter(Boolean);
    const raw = options.env?.TRUST5_WORKSPACE_ROOTS ?? process.env.TRUST5_WORKSPACE_ROOTS ?? "";
    return raw.split(path.delimiter).map((item) => item.trim()).filter(Boolean);
}
async function getWorkspaces(options = {}) {
    const roots = configuredRoots(options);
    const result = [];
    for (let index = 0; index < roots.length && index < 20; index++) {
        try {
            const canonical = await fs.realpath(path.resolve(roots[index]));
            const stat = await fs.stat(canonical);
            if (!stat.isDirectory()) continue;
            result.push({ id: "workspace-" + index, name: path.basename(canonical) || canonical, path: canonical });
        } catch (_) { /* Invalid or unavailable roots are not exposed. */ }
    }
    return result;
}
function workspaceById(workspaces, id) {
    const workspace = workspaces.find((item) => item.id === id);
    if (!workspace) throw codedError("Workspace not found or not configured.", "NOT_FOUND");
    return workspace;
}
function safeRelativePath(value) {
    const input = String(value || "").replace(/\\/g, "/");
    if (input.includes("\0") || input.startsWith("/") || /^[a-zA-Z]:/.test(input) ||
        input.split("/").some((part) => part === "..")) {
        throw codedError("Path must stay inside the selected workspace.", "FORBIDDEN");
    }
    return input;
}
function isWithin(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
}
function isBlocked(name) {
    const lower = String(name || "").toLowerCase();
    return lower.startsWith(".") || BLOCKED_NAMES.has(lower) || lower.endsWith(".pem") ||
        lower.endsWith(".key") || lower.endsWith(".p12") || lower.endsWith(".pfx") ||
        lower.includes("credential") || lower.includes("secret") || lower.includes("password");
}
async function resolveWorkspaceTarget(workspace, relative) {
    const clean = safeRelativePath(relative);
    const target = path.resolve(workspace.path, clean || ".");
    if (!isWithin(workspace.path, target)) throw codedError("Path must stay inside the selected workspace.", "FORBIDDEN");
    let real;
    try { real = await fs.realpath(target); } catch (error) {
        if (error.code === "ENOENT") throw codedError("File or folder not found.", "NOT_FOUND");
        throw error;
    }
    if (!isWithin(workspace.path, real)) throw codedError("Symbolic links outside the workspace are blocked.", "FORBIDDEN");
    return real;
}
async function listWorkspaceFiles(workspaces, workspaceId, relative = "") {
    const workspace = workspaceById(workspaces, workspaceId);
    const target = await resolveWorkspaceTarget(workspace, relative);
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) throw codedError("Selected path is not a folder.", "VALIDATION_ERROR");
    const entries = await fs.readdir(target, { withFileTypes: true });
    return entries.filter((entry) => !isBlocked(entry.name) && !entry.isSymbolicLink())
        .slice(0, 200)
        .filter((entry) => entry.isDirectory() || (entry.isFile() && SAFE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())))
        .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" }))
        .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1);
}
async function readWorkspaceFile(workspaces, workspaceId, relative) {
    const workspace = workspaceById(workspaces, workspaceId);
    const target = await resolveWorkspaceTarget(workspace, relative);
    const name = path.basename(target);
    if (isBlocked(name) || !SAFE_EXTENSIONS.has(path.extname(name).toLowerCase())) {
        throw codedError("This file type or filename is excluded from Companion access.", "FORBIDDEN");
    }
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw codedError("Selected path is not a file.", "VALIDATION_ERROR");
    if (stat.size > MAX_FILE_BYTES) throw codedError("File exceeds the 1 MB read limit.", "TOO_LARGE");
    const content = await fs.readFile(target, "utf8");
    if (content.includes("\0")) throw codedError("Binary files cannot be opened as text.", "UNSUPPORTED");
    return { name, path: path.relative(workspace.path, target).split(path.sep).join("/"), size: stat.size, content };
}
async function launchApprovedApp(name, options = {}) {
    const executable = APPS[String(name || "").toLowerCase()];
    if (!executable) throw codedError("That application is not on the approved launch list.", "FORBIDDEN");
    const spawnImpl = options.spawn || spawn;
    return new Promise((resolve, reject) => {
        let child;
        try { child = spawnImpl(executable, [], { detached: true, stdio: "ignore", windowsHide: false, shell: false }); }
        catch (_) { reject(codedError("Windows could not start the requested application.", "LAUNCH_FAILED")); return; }
        child.once("error", () => reject(codedError("Windows could not start the requested application.", "LAUNCH_FAILED")));
        child.once("spawn", () => {
            child.unref?.();
            resolve({ app: String(name).toLowerCase(), launched: true });
        });
    });
}
module.exports = { APPS, SAFE_EXTENSIONS, MAX_FILE_BYTES, getWorkspaces, listWorkspaceFiles, readWorkspaceFile, launchApprovedApp, safeRelativePath, isWithin };
