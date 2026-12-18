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

    async function propose(workspaces, workspaceId, relativePath, content) {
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
        return {
            id, path: proposal.relativePath, status: proposal.status,
            originalHash: proposal.originalHash, proposedHash: proposal.proposedHash,
            beforePreview: original.content.slice(0, 8000),
            afterPreview: content.slice(0, 8000),
            truncated: original.content.length > 8000 || content.length > 8000,
        };
    }

    async function apply(workspaces, proposalId) {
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
        return { id: proposal.id, path: proposal.relativePath, applied: true, backupAvailable: true, newHash: proposal.proposedHash };
    }

    async function rollback(workspaces, proposalId) {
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
        return { id: proposal.id, path: proposal.relativePath, rolledBack: true };
    }

    function discard(proposalId) {
        const proposal = proposals.get(String(proposalId));
        if (!proposal || proposal.status !== "pending") return false;
        proposals.delete(String(proposalId));
        return true;
    }
    return { propose, apply, rollback, discard };
}
module.exports = { createWorkspaceChangeManager, MAX_EDIT_BYTES };
