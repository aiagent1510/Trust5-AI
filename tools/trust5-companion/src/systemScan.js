"use strict";

const osDefault = require("node:os");
const fsDefault = require("node:fs/promises");
const path = require("node:path");
const { execFile: execFileDefault } = require("node:child_process");
const { promisify } = require("node:util");
const execFilePromise = promisify(execFileDefault);
const { scanStorage } = require("./systemInventory");

const KNOWN_COMMANDS = [
    ["node", "Node.js"], ["npm", "npm"], ["python", "Python"], ["python3", "Python 3"],
    ["git", "Git"], ["docker", "Docker"], ["ollama", "Ollama CLI"], ["code", "Visual Studio Code"],
    ["nvidia-smi", "NVIDIA GPU tools"], ["pwsh", "PowerShell 7"]
];
const KNOWN_APPS = [
    { id: "ollama", name: "Ollama", paths: ["Ollama/Ollama.exe", "Programs/Ollama/Ollama.exe"] },
    { id: "lm-studio", name: "LM Studio", paths: ["LM Studio/LM Studio.exe", "Programs/LM Studio/LM Studio.exe"] },
    { id: "vscode", name: "Visual Studio Code", paths: ["Microsoft VS Code/Code.exe", "Programs/Microsoft VS Code/Code.exe"] },
    { id: "cursor", name: "Cursor", paths: ["Programs/Cursor/Cursor.exe", "Cursor/Cursor.exe"] },
    { id: "docker-desktop", name: "Docker Desktop", paths: ["Docker/Docker/Docker Desktop.exe", "Programs/Docker/Docker/Docker Desktop.exe"] }
];
const LOCAL_AI_SERVICES = [
    { id: "ollama", name: "Ollama", url: "http://127.0.0.1:11434/api/tags", kind: "ollama" },
    { id: "lm-studio", name: "LM Studio", url: "http://127.0.0.1:1234/v1/models", kind: "openai" },
    { id: "localai", name: "LocalAI", url: "http://127.0.0.1:8080/v1/models", kind: "openai" },
    { id: "llama-cpp", name: "llama.cpp server", url: "http://127.0.0.1:8081/v1/models", kind: "openai" }
];

function safeErrorCode(error) {
    if (error && ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH"].includes(error.code)) return "unavailable";
    return "not_detected";
}

function createSystemScanner(options = {}) {
    const os = options.os || osDefault;
    const fs = options.fs || fsDefault;
    const fetchImpl = options.fetch || globalThis.fetch;
    const scanStorageImpl = options.scanStorage || scanStorage;
    const execFile = options.execFile || ((file, args, config) => execFilePromise(file, args, config));
    const platform = options.platform || os.platform();
    const env = options.env || process.env;

    async function runFixedCommand(file, args) {
        try {
            const result = await execFile(file, args, { timeout: 2500, windowsHide: true, maxBuffer: 1024 * 1024 });
            return String(result.stdout || "").trim();
        } catch (_) { return ""; }
    }

    async function commandAvailable(command) {
        const locator = platform === "win32" ? "where.exe" : "which";
        const output = await runFixedCommand(locator, [command]);
        if (!output) return null;
        const location = output.split(/\r?\n/)[0].trim();
        const version = await runFixedCommand(command, ["--version"]);
        return { location, version: version.slice(0, 120) };
    }

    async function detectRuntimes() {
        return Promise.all(KNOWN_COMMANDS.map(async ([command, label]) => {
            const detected = await commandAvailable(command);
            return detected ? { id: command, name: label, available: true, ...detected } : { id: command, name: label, available: false };
        }));
    }

    async function detectInstalledApps() {
        const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA, env.APPDATA].filter(Boolean);
        const results = [];
        for (const app of KNOWN_APPS) {
            let location = "";
            for (const root of roots) {
                for (const relative of app.paths) {
                    const candidate = path.join(root, relative);
                    try { await fs.access(candidate); location = candidate; break; } catch (_) {}
                }
                if (location) break;
            }
            if (location) results.push({ id: app.id, name: app.name, installed: true, location });
        }
        return results;
    }

    async function detectGpu() {
        if (platform === "win32") {
            const script = "Get-CimInstance Win32_VideoController | Select-Object -Property Name,DriverVersion,AdapterRAM | ConvertTo-Json -Compress";
            const raw = await runFixedCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
            if (raw) {
                try {
                    const parsed = JSON.parse(raw);
                    const rows = Array.isArray(parsed) ? parsed : [parsed];
                    return rows.filter((item) => item && item.Name).map((item) => ({ name: String(item.Name).slice(0, 160), driverVersion: String(item.DriverVersion || "").slice(0, 40), memoryBytes: Number(item.AdapterRAM) || null }));
                } catch (_) {}
            }
        }
        const raw = await runFixedCommand("nvidia-smi", ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"]);
        return raw.split(/\r?\n/).filter(Boolean).map((line) => ({ name: line.split(",")[0].trim().slice(0, 160), details: line.slice(0, 300) }));
    }

    async function detectDisks() {
        if (platform === "win32") {
            const script = 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object -Property DeviceID,Size,FreeSpace,VolumeName | ConvertTo-Json -Compress';
            const raw = await runFixedCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
            try {
                const parsed = JSON.parse(raw);
                const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
                return rows.map((item) => ({ name: String(item.DeviceID || "").slice(0, 8), volume: String(item.VolumeName || "").slice(0, 80), totalBytes: Number(item.Size) || 0, freeBytes: Number(item.FreeSpace) || 0 }));
            } catch (_) { return []; }
        }
        const raw = await runFixedCommand("df", ["-Pk"]);
        return raw.split(/\r?\n/).slice(1).filter(Boolean).map((line) => {
            const cols = line.trim().split(/\s+/);
            return { name: cols[0].slice(0, 100), totalBytes: (Number(cols[1]) || 0) * 1024, freeBytes: (Number(cols[3]) || 0) * 1024, mount: cols.slice(5).join(" ").slice(0, 120) };
        }).filter((item) => item.totalBytes > 0).slice(0, 16);
    }

    async function detectLocalAiServices() {
        if (typeof fetchImpl !== "function") return [];
        return Promise.all(LOCAL_AI_SERVICES.map(async (service) => {
            try {
                const response = await fetchImpl(service.url, { method: "GET", cache: "no-store", signal: AbortSignal.timeout(2500) });
                if (!response.ok) return { id: service.id, name: service.name, available: false, status: response.status };
                const payload = await response.json().catch(() => ({}));
                const rows = service.kind === "ollama" ? payload.models : payload.data;
                const models = Array.isArray(rows) ? rows.map((model) => String(model.name || model.id || "").slice(0, 160)).filter(Boolean).slice(0, 100) : [];
                return { id: service.id, name: service.name, available: true, models };
            } catch (error) {
                return { id: service.id, name: service.name, available: false, status: safeErrorCode(error) };
            }
        }));
    }

    async function scan() {
        const interfaces = os.networkInterfaces ? os.networkInterfaces() : {};
        const network = Object.entries(interfaces || {}).flatMap(([name, entries]) => (entries || [])
            .filter((entry) => !entry.internal)
            .map((entry) => ({ name: String(name).slice(0, 60), family: entry.family, address: entry.address })));
        const [runtimes, installedApps, gpu, disks, aiServices, storageInventory] = await Promise.all([
            detectRuntimes(), detectInstalledApps(), detectGpu(), detectDisks(), detectLocalAiServices(),
            Promise.resolve().then(() => scanStorageImpl()).catch(() => ({ available: false, volumes: [], physicalDisks: [], storageDevices: [], gpus: [], battery: null, eventHealth: null, gpuTelemetry: [] }))
        ]);
        const gpuInventory = storageInventory.available && storageInventory.gpus?.length
            ? storageInventory.gpus.map((item) => ({
                ...gpu.find((existing) => existing.name === item.name),
                ...item,
                memoryBytes: gpu.find((existing) => existing.name === item.name)?.memoryBytes ?? null
            }))
            : gpu;
        return {
            schemaVersion: 1,
            scannedAt: new Date().toISOString(),
            machine: { hostname: os.hostname(), platform, release: os.release(), architecture: os.arch(), uptimeSeconds: Math.floor(os.uptime()) },
            hardware: {
                cpu: { model: os.cpus()?.[0]?.model || "Unknown", logicalCores: os.cpus()?.length || 0 },
                memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
                gpu: gpuInventory,
                disks,
                volumes: storageInventory.volumes || [],
                physicalDisks: storageInventory.physicalDisks || [],
                storageDevices: storageInventory.storageDevices || [],
                battery: storageInventory.battery || null,
                eventHealth: storageInventory.eventHealth || null,
                gpuTelemetry: Array.isArray(storageInventory.gpuTelemetry) ? storageInventory.gpuTelemetry : [],
                storageInventoryAvailable: Boolean(storageInventory.available)
            },
            runtimes,
            installedApps,
            aiServices,
            networkInterfaces: network,
            scanScope: "This computer only. No network discovery, credential inspection, file-content scanning or remote access is performed."
        };
    }

    return { scan };
}

module.exports = { createSystemScanner, KNOWN_COMMANDS, KNOWN_APPS, LOCAL_AI_SERVICES };
