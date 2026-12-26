"use strict";
// Pairing and revocation for remote Companion devices.
//
// - Pairing codes are short-lived (5 minutes by default) and single use. Only a
//   salted hash is stored; the plain code is shown once at creation.
// - Each paired device gets its own random token and a least-privilege
//   capability list from CAPABILITIES. Only a salted hash of the token is
//   stored, so the plaintext token exists only in the redeem response.
// - Revoking a device stops its token at once. rotateToken() replaces a token
//   and the old token stops working at once. revokeAll() revokes every device.
// - Health is derived from lastSeenAt: online, offline or revoked.
// State is a small JSON file written atomically with mode 0600.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const CAPABILITIES = Object.freeze(["screen", "mouse_keyboard", "files", "update"]);
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
const MIN_PAIRING_TTL_MS = 30 * 1000;
const MAX_PAIRING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_OFFLINE_AFTER_MS = 2 * 60 * 1000;
const DEFAULT_HISTORY_LIMIT = 100;
const MAX_PAIRING_CODES = 50;
const MAX_DEVICES = 100;

function codedError(message, code) { const error = new Error(message); error.code = code; return error; }
function validationError(message) { return codedError(message, "VALIDATION_ERROR"); }

function wholeNumber(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
}

function hashSecret(secret, salt) {
    return crypto.createHash("sha256").update(salt + ":" + secret).digest("hex");
}

function sameHash(a, b) {
    const left = Buffer.from(String(a), "hex");
    const right = Buffer.from(String(b), "hex");
    return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

// Short, human-typed code: 12 hex characters (48 random bits), uppercase.
function generateCode() {
    return crypto.randomBytes(6).toString("hex").toUpperCase();
}

function normalizeCode(value) {
    if (typeof value !== "string") return "";
    return value.trim().replace(/[\s-]/g, "").toUpperCase();
}

function generateToken() {
    return "t5dev_" + crypto.randomBytes(32).toString("hex");
}

function validateCapabilities(value) {
    if (!Array.isArray(value) || !value.length) {
        throw validationError("Name at least one capability from: " + CAPABILITIES.join(", ") + ".");
    }
    const out = [];
    for (const item of value) {
        if (typeof item !== "string" || !CAPABILITIES.includes(item)) {
            throw validationError("Unknown capability. Use only: " + CAPABILITIES.join(", ") + ".");
        }
        if (!out.includes(item)) out.push(item);
    }
    return out;
}

function validateName(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    if (typeof value !== "string") throw validationError("Device name must be text.");
    const name = value.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!name) return fallback;
    return name;
}

function defaultState() {
    return { version: 1, pairingCodes: [], devices: [], history: {} };
}

function createDevicePairing(options = {}) {
    const filePath = options.filePath || "";
    const now = options.now || (() => Date.now());
    const defaultCodeTtlMs = wholeNumber(options.pairingTtlMs, DEFAULT_PAIRING_TTL_MS, MIN_PAIRING_TTL_MS, MAX_PAIRING_TTL_MS);
    const offlineAfterMs = wholeNumber(options.offlineAfterMs, DEFAULT_OFFLINE_AFTER_MS, 1000, 60 * 60 * 1000);
    const historyLimit = wholeNumber(options.historyLimit, DEFAULT_HISTORY_LIMIT, 1, 500);
    const codeGenerator = options.codeGenerator || generateCode;
    const tokenGenerator = options.tokenGenerator || generateToken;

    let state = loadState();

    // Reload from disk before each operation. Two stores can share one file
    // (for example the server and a helper script), and neither may overwrite
    // the other's changes with a stale whole-file copy. If the file cannot be
    // read now, the last good copy in memory is kept.
    function refreshState() {
        if (!filePath) return;
        try { state = loadState(); } catch (_) { /* keep the last readable copy */ }
    }

    function loadState() {
        if (!filePath) return defaultState();
        let raw;
        try { raw = fs.readFileSync(filePath, "utf8"); }
        catch (error) {
            if (error.code === "ENOENT") return defaultState();
            throw codedError("Device pairing store is unreadable; it was not overwritten.", "STORE_READ_FAILED");
        }
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || parsed.version !== 1) throw new Error("bad state");
            return {
                version: 1,
                pairingCodes: Array.isArray(parsed.pairingCodes) ? parsed.pairingCodes : [],
                devices: Array.isArray(parsed.devices) ? parsed.devices : [],
                history: parsed.history && typeof parsed.history === "object" && !Array.isArray(parsed.history) ? parsed.history : {},
            };
        } catch (_) {
            throw codedError("Device pairing store is unreadable; it was not overwritten.", "STORE_READ_FAILED");
        }
    }

    function saveState() {
        if (!filePath) return;
        fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
        // A unique temp name so two writers never share one temp file.
        const temp = filePath + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
        fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
        fs.renameSync(temp, filePath);
    }

    function publicDevice(device) {
        const revoked = !!device.revokedAt;
        const online = !revoked && (now() - device.lastSeenAt) <= offlineAfterMs;
        return {
            id: device.id,
            name: device.name,
            capabilities: [...device.capabilities],
            createdAt: device.createdAt,
            lastSeenAt: device.lastSeenAt,
            revokedAt: device.revokedAt || null,
            rotatedAt: device.rotatedAt || null,
            status: revoked ? "revoked" : online ? "online" : "offline",
        };
    }

    function prunePairingCodes() {
        if (state.pairingCodes.length <= MAX_PAIRING_CODES) return;
        const sorted = [...state.pairingCodes].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_PAIRING_CODES);
        state.pairingCodes = sorted.sort((a, b) => a.createdAt - b.createdAt);
    }

    function createPairingCode(input = {}) {
        refreshState();
        const capabilities = validateCapabilities(input.capabilities === undefined ? ["screen"] : input.capabilities);
        const name = validateName(input.name, "Remote device");
        const ttlMs = wholeNumber(input.ttlMs, defaultCodeTtlMs, MIN_PAIRING_TTL_MS, MAX_PAIRING_TTL_MS);
        const createdAt = now();
        const code = String(codeGenerator());
        if (!code) throw codedError("Could not generate a pairing code.", "INTERNAL_ERROR");
        const salt = crypto.randomBytes(16).toString("hex");
        const record = {
            id: "pair_" + crypto.randomBytes(6).toString("hex"),
            name,
            capabilities,
            salt,
            hashCode: hashSecret(normalizeCode(code), salt),
            createdAt,
            expiresAt: createdAt + ttlMs,
            usedAt: null,
            usedByDeviceId: null,
        };
        state.pairingCodes.push(record);
        prunePairingCodes();
        saveState();
        // The plain code is returned once here and never stored.
        return { id: record.id, code, name, capabilities: [...capabilities], createdAt, expiresAt: record.expiresAt };
    }

    function listPairingCodes() {
        refreshState();
        const at = now();
        return state.pairingCodes.map((record) => ({
            id: record.id, name: record.name, capabilities: [...record.capabilities],
            createdAt: record.createdAt, expiresAt: record.expiresAt,
            usedAt: record.usedAt || null, used: !!record.usedAt, expired: at >= record.expiresAt && !record.usedAt,
        }));
    }

    function findCodeBySecret(code) {
        const normalized = normalizeCode(code);
        if (!normalized) return null;
        const at = now();
        for (const record of state.pairingCodes) {
            if (record.usedAt || at >= record.expiresAt) continue;
            if (sameHash(hashSecret(normalized, record.salt), record.hashCode)) return record;
        }
        return null;
    }

    function redeemPairingCode(input = {}) {
        refreshState();
        const record = findCodeBySecret(input.code);
        if (!record) {
            throw codedError("Pairing code is not valid, has expired, or was already used.", "PAIRING_INVALID");
        }
        if (state.devices.length >= MAX_DEVICES) {
            throw codedError("The device limit was reached. Revoke an old device first.", "CONFLICT");
        }
        const at = now();
        const token = String(tokenGenerator());
        const salt = crypto.randomBytes(16).toString("hex");
        const device = {
            id: "dev_" + crypto.randomBytes(6).toString("hex"),
            name: validateName(input.name, record.name),
            capabilities: [...record.capabilities],
            salt,
            hashToken: hashSecret(token, salt),
            createdAt: at,
            lastSeenAt: at,
            revokedAt: null,
            rotatedAt: null,
            pairedWithCodeId: record.id,
        };
        record.usedAt = at;
        record.usedByDeviceId = device.id;
        state.devices.push(device);
        saveState();
        return { device: publicDevice(device), token };
    }

    function findActiveDeviceByToken(token) {
        refreshState();
        if (typeof token !== "string" || !token) return null;
        for (const device of state.devices) {
            if (device.revokedAt) continue;
            if (sameHash(hashSecret(token, device.salt), device.hashToken)) return device;
        }
        return null;
    }

    // Returns the public device for an active token, or null. Does not update
    // lastSeenAt (see touch).
    function verifyToken(token) {
        const device = findActiveDeviceByToken(token);
        return device ? publicDevice(device) : null;
    }

    // Verifies an active token and records that the device was seen now.
    function touch(token) {
        const device = findActiveDeviceByToken(token);
        if (!device) return null;
        device.lastSeenAt = now();
        saveState();
        return publicDevice(device);
    }

    // Device request authentication with capability enforcement. Throws
    // DEVICE_UNAUTHORIZED for a bad or revoked token and FORBIDDEN when the
    // device does not hold the requested capability.
    function authorize(token, capability) {
        const device = findActiveDeviceByToken(token);
        if (!device) throw codedError("Device token is missing, invalid or revoked.", "DEVICE_UNAUTHORIZED");
        if (typeof capability !== "string" || !CAPABILITIES.includes(capability)) {
            throw validationError("Unknown capability. Use only: " + CAPABILITIES.join(", ") + ".");
        }
        if (!device.capabilities.includes(capability)) {
            const error = codedError("This device is not allowed to use the " + capability + " capability.", "FORBIDDEN");
            error.deviceId = device.id;
            throw error;
        }
        device.lastSeenAt = now();
        saveState();
        return publicDevice(device);
    }

    function listDevices() {
        refreshState();
        return state.devices.map(publicDevice);
    }

    function findDevice(id) {
        return state.devices.find((d) => d.id === id) || null;
    }

    function getDevice(id) {
        refreshState();
        const device = findDevice(id);
        return device ? publicDevice(device) : null;
    }

    function revokeDevice(id) {
        refreshState();
        const device = findDevice(id);
        if (!device) throw codedError("Device was not found.", "NOT_FOUND");
        if (!device.revokedAt) {
            device.revokedAt = now();
            saveState();
        }
        return publicDevice(device);
    }

    function revokeAll() {
        refreshState();
        const at = now();
        let count = 0;
        for (const device of state.devices) {
            if (!device.revokedAt) { device.revokedAt = at; count++; }
        }
        if (count) saveState();
        return count;
    }

    function rotateToken(id) {
        refreshState();
        const device = findDevice(id);
        if (!device) throw codedError("Device was not found.", "NOT_FOUND");
        if (device.revokedAt) throw codedError("Revoked devices cannot get a new token. Pair the device again.", "CONFLICT");
        const token = String(tokenGenerator());
        const salt = crypto.randomBytes(16).toString("hex");
        device.salt = salt;
        device.hashToken = hashSecret(token, salt);
        device.rotatedAt = now();
        saveState();
        return { device: publicDevice(device), token };
    }

    function recordExecution(deviceId, entry = {}) {
        refreshState();
        if (!findDevice(deviceId)) throw codedError("Device was not found.", "NOT_FOUND");
        const capability = typeof entry.capability === "string" ? entry.capability : "";
        if (!CAPABILITIES.includes(capability)) throw validationError("Unknown capability. Use only: " + CAPABILITIES.join(", ") + ".");
        const action = typeof entry.action === "string" ? entry.action.replace(/\s+/g, " ").trim().slice(0, 120) : "";
        const outcome = typeof entry.outcome === "string" && entry.outcome ? entry.outcome.slice(0, 40) : "done";
        if (!action) throw validationError("An execution history entry needs an action.");
        const list = Array.isArray(state.history[deviceId]) ? state.history[deviceId] : [];
        list.push({ at: Number.isFinite(entry.at) ? entry.at : now(), capability, action, outcome });
        state.history[deviceId] = list.slice(-historyLimit);
        saveState();
        return state.history[deviceId][state.history[deviceId].length - 1];
    }

    function getHistory(deviceId, historyOptions = {}) {
        refreshState();
        if (!findDevice(deviceId)) throw codedError("Device was not found.", "NOT_FOUND");
        const limit = wholeNumber(historyOptions.limit, historyLimit, 1, historyLimit);
        const list = Array.isArray(state.history[deviceId]) ? state.history[deviceId] : [];
        return list.slice(-limit).map((item) => ({ ...item }));
    }

    return {
        createPairingCode, redeemPairingCode, listPairingCodes,
        verifyToken, touch, authorize,
        listDevices, getDevice, revokeDevice, revokeAll, rotateToken,
        recordExecution, getHistory,
    };
}

module.exports = {
    CAPABILITIES,
    DEFAULT_PAIRING_TTL_MS,
    DEFAULT_OFFLINE_AFTER_MS,
    DEFAULT_HISTORY_LIMIT,
    validateCapabilities,
    createDevicePairing,
};
