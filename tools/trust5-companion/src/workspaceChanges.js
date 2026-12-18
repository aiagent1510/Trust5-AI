"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { readWorkspaceFile } = require("./workspace");

const MAX_EDIT_BYTES = 1024 * 1024;
function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function digest(value) { return crypto.createHash("sha256").update(value, "utf8").digest("hex"); }

function createWorkspaceChangeManager(options = {}) {
    const proposals = new Map();
    const backupDir = options.backupDir || path.join(os.homedir(), ".trust5-companion", "backups");
    const statePath = path.join(backupDir, "proposals.json");
    let loaded = false;
    let loadPromise = null;
    async function ensureLoaded() {
        if (loaded) return;
        if (!loadPromise) loadPromise = (async () => {
            await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
            try {
                const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
                if (Array.isArray(saved)) saved.slice(-20).forEach((item) => {
                    if (item && /^[a-f0-9-]{36}$/.test(item.id || "") && typeof item.workspaceId === "string" && typeof item.relativePath === "string" && typeof item.originalContent === "string" && typeof item.proposedContent === "string" && ["pending", "applied", "rolled-back"].includes(item.status)) {
                        if (item.status === "applied") item.backupPath = path.join(backupDir, item.id + ".bak");
                        proposals.set(item.id, item);
                    }
                });
            } catch (error) { if (error.code !== "ENOENT") throw codedError("Saved file-edit history could not be loaded.", "STATE_ERROR"); }
            loaded = true;
        })();
        try { await loadPromise; } finally { loadPromise = null; }
    }
    async function persist() {
        await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
        const temp = statePath + ".tmp";
        await fs.writeFile(temp, JSON.stringify([...proposals.values()].slice(-20)), { flag: "w", mode: 0o600 });
        await fs.rename(temp, statePath);
    }

    async function propose(workspaces, workspaceId, relativePath, content) {
        await ensureLoaded();
        if (proposals.size >= 20) {
            const retired = [...proposals.values()].find((item) => item.status === "rolled-back");
            if (!retired) throw codedError("The file-edit history is full. Roll back an applied change or discard a pending proposal first.", "CONFLICT");
            proposals.delete(retired.id);
            await persist();
        }
        if (typeof content !== "string" || !content.trim() || Buffer.byteLength(content, "utf8") > MAX_EDIT_BYTES || content.includes("\0")) {
            throw codedError("Proposed file content must be non-empty text no larger than 1 MB.", "VALIDATION_ERROR");
        }
        const original = await readWorkspaceFile(workspaces, workspaceId, relativePath);
        if (original.size > MAX_EDIT_BYTES) throw codedError("The original file exceeds the 1 MB edit limit.", "TOO_LARGE");
        const id = crypto.randomUUID();
        const proposal = {
            id, workspaceId, relativePath: original.path,
            originalContent: original.content, proposedContent: content,
            originalHash: digest(original.content), proposedHash: digest(content),
            status: "pending", createdAt: new Date().toISOString(),
        };
        proposals.set(id, proposal);
        await persist();
        return {
            id, path: proposal.relativePath, status: proposal.status,
            originalHash: proposal.originalHash, proposedHash: proposal.proposedHash,
            beforePreview: original.content.slice(0, 8000),
            afterPreview: content.slice(0, 8000),
            truncated: original.content.length > 8000 || content.length > 8000,
        };
    }

    async function apply(workspaces, proposalId) {
        await ensureLoaded();
        const proposal = proposals.get(String(proposalId));
        if (!proposal || proposal.status !== "pending") throw codedError("Pending edit proposal not found.", "NOT_FOUND");
        const workspace = workspaces.find((item) => item.id === proposal.workspaceId);
        if (!workspace) throw codedError("Workspace is no longer configured.", "NOT_FOUND");
        const current = await readWorkspaceFile(workspaces, proposal.workspaceId, proposal.relativePath);
        if (digest(current.content) !== proposal.originalHash) throw codedError("File changed after the preview. Reopen it and create a new proposal.", "CONFLICT");
        const target = path.resolve(workspace.path, proposal.relativePath);
        const stat = await fs.lstat(target);
        if (!stat.isFile() || stat.isSymbolicLink()) throw codedError("Only existing regular files can be edited.", "FORBIDDEN");
        await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
        const backupPath = path.join(backupDir, proposal.id + ".bak");
        await fs.writeFile(backupPath, proposal.originalContent, { flag: "wx", mode: 0o600 });
        const tempPath = target + ".trust5-" + proposal.id + ".tmp";
        try {
            await fs.writeFile(tempPath, proposal.proposedContent, { flag: "wx", mode: 0o600 });
            const latest = await readWorkspaceFile(workspaces, proposal.workspaceId, proposal.relativePath);
            if (digest(latest.content) !== proposal.originalHash) throw codedError("File changed during the edit. The proposed change was not applied.", "CONFLICT");
            await fs.rename(tempPath, target);
        } catch (error) {
            await fs.rm(tempPath, { force: true }).catch(() => {});
            await fs.rm(backupPath, { force: true }).catch(() => {});
            throw error;
        }
        proposal.status = "applied";
        proposal.backupPath = backupPath;
        proposal.appliedAt = new Date().toISOString();
        await persist();
        return { id: proposal.id, path: proposal.relativePath, applied: true, backupAvailable: true, newHash: proposal.proposedHash };
    }

    async function rollback(workspaces, proposalId) {
        await ensureLoaded();
        const proposal = proposals.get(String(proposalId));
        if (!proposal || proposal.status !== "applied" || !proposal.backupPath) throw codedError("Applied edit with a backup was not found.", "NOT_FOUND");
        const workspace = workspaces.find((item) => item.id === proposal.workspaceId);
        if (!workspace) throw codedError("Workspace is no longer configured.", "NOT_FOUND");
        const current = await readWorkspaceFile(workspaces, proposal.workspaceId, proposal.relativePath);
        if (digest(current.content) !== proposal.proposedHash) throw codedError("File has changed since the edit. Automatic rollback was stopped to avoid overwriting newer work.", "CONFLICT");
        const backup = await fs.readFile(proposal.backupPath, "utf8");
        if (digest(backup) !== proposal.originalHash) throw codedError("The backup failed its integrity check.", "CONFLICT");
        const target = path.resolve(workspace.path, proposal.relativePath);
        const tempPath = target + ".trust5-rollback-" + proposal.id + ".tmp";
        await fs.writeFile(tempPath, backup, { flag: "wx", mode: 0o600 });
        try { await fs.rename(tempPath, target); }
        catch (error) { await fs.rm(tempPath, { force: true }).catch(() => {}); throw error; }
        proposal.status = "rolled-back";
        proposal.rolledBackAt = new Date().toISOString();
        await persist();
        return { id: proposal.id, path: proposal.relativePath, rolledBack: true };
    }

    async function get(proposalId) {
        await ensureLoaded();
        const item = proposals.get(String(proposalId));
        if (!item) throw codedError("Edit proposal not found.", "NOT_FOUND");
        return {
            id: item.id, workspaceId: item.workspaceId, path: item.relativePath,
            status: item.status, createdAt: item.createdAt,
            originalHash: item.originalHash, proposedHash: item.proposedHash,
            beforePreview: item.originalContent.slice(0, 8000),
            afterPreview: item.proposedContent.slice(0, 8000),
            truncated: item.originalContent.length > 8000 || item.proposedContent.length > 8000,
        };
    }

    async function list() {
        await ensureLoaded();
        return [...proposals.values()].map((item) => ({
            id: item.id, workspaceId: item.workspaceId, path: item.relativePath,
            status: item.status, createdAt: item.createdAt,
            appliedAt: item.appliedAt || null, rolledBackAt: item.rolledBackAt || null,
        })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    }

    async function discard(proposalId) {
        await ensureLoaded();
        const proposal = proposals.get(String(proposalId));
        if (!proposal || proposal.status !== "pending") return false;
        proposals.delete(String(proposalId));
        await persist();
        return true;
    }
    return { propose, apply, rollback, discard, list, get };
}
module.exports = { createWorkspaceChangeManager, MAX_EDIT_BYTES };
