"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const ALLOWED_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".css", ".html", ".md", ".yaml", ".yml", ".txt", ".py", ".go", ".rs", ".java", ".cs", ".vue", ".svelte"]);
const DENIED_SEGMENTS = new Set([".git", "node_modules", ".ssh", ".aws", ".azure", ".config", "secrets", "credentials", ".trust5-backups"]);
const MAX_FILE_BYTES = 250 * 1024;
const MAX_PROPOSALS = 40;
const MAX_LISTED_FILES = 1000;
function isAllowedFile(relative) {
    const normalized = String(relative || "").replace(/\\/g, "/");
    const segments = normalized.split("/");
    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || segments.some((segment) => !segment || segment === "." || segment === ".." || segment.includes(":") || DENIED_SEGMENTS.has(segment.toLowerCase()) || /^\.env($|\.)/i.test(segment))) return false;
    return ALLOWED_EXTENSIONS.has(path.extname(segments.at(-1)).toLowerCase());
}
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function createWorkspaceManager({ root, stateDir, now = () => new Date().toISOString(), maxBytes = MAX_FILE_BYTES }) {
    if (!root) throw new Error("Set TRUST5_WORKSPACE_ROOT to an explicitly selected project directory before enabling workspace changes.");
    let resolvedRoot;
    let proposals = [];
    let serial = Promise.resolve();
    const storePath = path.join(stateDir, "workspace-proposals.json");
    const backupDir = path.join(stateDir, "workspace-backups");
    async function persist() {
        await fs.mkdir(stateDir, { recursive: true });
        const temporary = storePath + ".tmp";
        await fs.writeFile(temporary, JSON.stringify(proposals), { mode: 0o600 });
        await fs.rename(temporary, storePath);
    }
    function mutate(operation) {
        const next = serial.then(operation);
        serial = next.catch(() => {});
        return next;
    }
    async function resolveSafe(relative, { allowMissingLeaf = false } = {}) {
        if (!resolvedRoot) throw new Error("Workspace has not been initialized.");
        if (!isAllowedFile(relative)) throw new Error("This path is outside the allowed project-file policy.");
        const target = path.resolve(resolvedRoot, relative);
        const rel = path.relative(resolvedRoot, target);
        if (!rel || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("Path escapes the selected workspace.");
        const parts = rel.split(path.sep);
        let cursor = resolvedRoot;
        for (let index = 0; index < parts.length; index += 1) {
            cursor = path.join(cursor, parts[index]);
            try {
                const stat = await fs.lstat(cursor);
                if (stat.isSymbolicLink()) throw new Error("Symbolic links are not allowed in workspace paths.");
                if (index < parts.length - 1 && !stat.isDirectory()) throw new Error("A workspace path component is not a directory.");
            } catch (error) {
                if (allowMissingLeaf && index === parts.length - 1 && error.code === "ENOENT") break;
                throw error;
            }
        }
        return target;
    }
    return {
        async load() {
            resolvedRoot = await fs.realpath(root);
            const rootStat = await fs.stat(resolvedRoot);
            if (!rootStat.isDirectory()) throw new Error("TRUST5_WORKSPACE_ROOT must be a directory.");
            try {
                const loaded = JSON.parse(await fs.readFile(storePath, "utf8"));
                proposals = Array.isArray(loaded) ? loaded.filter((item) => item && typeof item.id === "string" && ["pending", "approved", "rolled-back", "rejected"].includes(item.status)).slice(-MAX_PROPOSALS) : [];
            } catch (error) { if (error.code !== "ENOENT") throw error; }
            return { enabled: true, fileCount: (await this.listFiles()).length };
        },
        status: async function () { return { enabled: Boolean(resolvedRoot), fileCount: resolvedRoot ? (await this.listFiles()).length : 0 }; },
        listFiles: async () => {
            if (!resolvedRoot) return [];
            const result = [];
            const walk = async (directory, prefix = "") => {
                if (result.length >= MAX_LISTED_FILES) return;
                for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
                    if (result.length >= MAX_LISTED_FILES) break;
                    if (entry.isSymbolicLink() || DENIED_SEGMENTS.has(entry.name.toLowerCase()) || /^\.env($|\.)/i.test(entry.name)) continue;
                    const relative = prefix ? prefix + "/" + entry.name : entry.name;
                    if (entry.isDirectory()) { await walk(path.join(directory, entry.name), relative); continue; }
                    if (entry.isFile() && isAllowedFile(relative)) result.push(relative);
                }
            };
            await walk(resolvedRoot);
            return result.sort((a, b) => a.localeCompare(b));
        },
        readFile: async (relative) => {
            const filename = await resolveSafe(relative);
            const stat = await fs.stat(filename);
            if (!stat.isFile() || stat.size > maxBytes) throw new Error("File is not a supported regular file or exceeds the 250 KB limit.");
            const bytes = await fs.readFile(filename);
            return { path: relative, content: bytes.toString("utf8"), sha256: sha256(bytes) };
        },
        propose: (relative, content, reason = "") => mutate(async () => {
            if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > maxBytes) throw new Error("Proposed file content must be text no larger than 250 KB.");
            if (typeof reason !== "string" || reason.length > 1000) throw new Error("Proposal reason must be 1,000 characters or fewer.");
            const filename = await resolveSafe(relative);
            const current = await fs.readFile(filename);
            if (current.byteLength > maxBytes) throw new Error("Current file exceeds the 250 KB limit.");
            const record = { id: crypto.randomUUID(), path: relative, reason: reason.trim(), status: "pending", baseSha256: sha256(current), proposedSha256: sha256(content), originalContent: current.toString("utf8"), proposedContent: content, createdAt: now(), updatedAt: now(), backupFile: "", appliedSha256: "", events: [{ type: "proposed", at: now() }] };
            proposals.push(record);
            proposals = proposals.slice(-MAX_PROPOSALS);
            await persist();
            return publicProposal(record, true);
        }),
        listProposals: async () => proposals.slice().reverse().map((item) => publicProposal(item, false)),
        getProposal: async (id) => { const item = proposals.find((entry) => entry.id === id); return item ? publicProposal(item, true) : null; },
        approve: (id) => mutate(async () => {
            const item = proposals.find((entry) => entry.id === id);
            if (!item) throw new Error("Proposal not found.");
            if (item.status !== "pending") throw new Error("Only pending proposals can be approved.");
            const filename = await resolveSafe(item.path);
            const current = await fs.readFile(filename);
            if (sha256(current) !== item.baseSha256) throw new Error("File changed since this proposal was prepared. Reject it and create a fresh proposal.");
            await fs.mkdir(backupDir, { recursive: true });
            const backupFile = path.join(backupDir, item.id + ".bak");
            await fs.writeFile(backupFile, current, { mode: 0o600, flag: "wx" });
            const temporary = filename + ".trust5-" + item.id + ".tmp";
            await fs.writeFile(temporary, item.proposedContent, { mode: 0o600, flag: "wx" });
            await fs.rename(temporary, filename);
            item.status = "approved"; item.backupFile = backupFile; item.appliedSha256 = item.proposedSha256; item.updatedAt = now();
            item.events = [...(item.events || []), { type: "approved-and-applied", at: item.updatedAt }].slice(-20);
            await persist();
            return publicProposal(item, true);
        }),
        rollback: (id) => mutate(async () => {
            const item = proposals.find((entry) => entry.id === id);
            if (!item || item.status !== "approved" || !item.backupFile) throw new Error("Only an applied proposal with a retained backup can be rolled back.");
            const filename = await resolveSafe(item.path);
            const current = await fs.readFile(filename);
            if (sha256(current) !== item.appliedSha256) throw new Error("File changed after the approved patch. Refusing to overwrite those later edits during rollback.");
            const backup = await fs.readFile(item.backupFile);
            const temporary = filename + ".trust5-rollback-" + item.id + ".tmp";
            await fs.writeFile(temporary, backup, { mode: 0o600, flag: "wx" });
            await fs.rename(temporary, filename);
            item.status = "rolled-back"; item.updatedAt = now();
            item.events = [...(item.events || []), { type: "rolled-back", at: item.updatedAt }].slice(-20);
            await persist();
            return publicProposal(item, false);
        }),
        reject: (id) => mutate(async () => {
            const item = proposals.find((entry) => entry.id === id);
            if (!item || item.status !== "pending") throw new Error("Only pending proposals can be rejected.");
            item.status = "rejected"; item.updatedAt = now();
            item.events = [...(item.events || []), { type: "rejected", at: item.updatedAt }].slice(-20);
            await persist();
            return publicProposal(item, false);
        }),
    };
}
function publicProposal(item, includeContent) {
    const { proposedContent, originalContent, ...summary } = item;
    return includeContent ? { ...summary, originalContent, proposedContent } : summary;
}
module.exports = { ALLOWED_EXTENSIONS, DENIED_SEGMENTS, MAX_FILE_BYTES, isAllowedFile, createWorkspaceManager };
