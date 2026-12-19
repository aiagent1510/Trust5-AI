"use strict";
const os = require("node:os");
const fs = require("node:fs/promises");

async function checkLocalOllama({ baseUrl = "http://127.0.0.1:11434", fetchImpl = globalThis.fetch, timeoutMs = 1800 } = {}) {
    let endpoint;
    try { endpoint = new URL(baseUrl); } catch (_) { return { configured: false, reachable: false }; }
    if (endpoint.protocol !== "http:" || !["localhost", "127.0.0.1", "::1"].includes(endpoint.hostname.replace(/[\\[\\]]/g, ""))) return { configured: false, reachable: false };
    if (typeof fetchImpl !== "function") return { configured: true, reachable: false };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(new URL("/api/version", endpoint), { signal: controller.signal });
        if (!response.ok) return { configured: true, reachable: false };
        const body = await response.json();
        return { configured: true, reachable: true, version: typeof body?.version === "string" ? body.version.slice(0, 40) : "unknown" };
    } catch (_) { return { configured: true, reachable: false }; }
    finally { clearTimeout(timer); }
}

async function sampleCpuUsage(osModule, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), sampleMs = 200) {
    const read = () => { const values = osModule.cpus(); return (Array.isArray(values) ? values : []).map((cpu) => cpu?.times || {}).map((times) => ({ idle: Number(times.idle) || 0, total: Object.values(times).reduce((sum, value) => sum + (Number(value) || 0), 0) })); };
    const before = read();
    if (!before.length || !before.some((cpu) => cpu.total > 0)) return null;
    await wait(sampleMs);
    const after = read();
    const deltas = before.map((cpu, index) => ({ idle: Math.max(0, (after[index]?.idle || 0) - cpu.idle), total: Math.max(0, (after[index]?.total || 0) - cpu.total) })).filter((cpu) => cpu.total > 0);
    const total = deltas.reduce((sum, cpu) => sum + cpu.total, 0);
    const idle = deltas.reduce((sum, cpu) => sum + Math.min(cpu.idle, cpu.total), 0);
    return total ? Math.round((1 - idle / total) * 100) : null;
}

async function collectHostDiagnostics({ osModule = os, fsModule = fs, now = Date.now, ollamaUrl = "http://127.0.0.1:11434", fetchImpl = globalThis.fetch, wait } = {}) {
    const cpuUsagePercent = await sampleCpuUsage(osModule, wait);
    const total = Math.max(0, Number(osModule.totalmem()) || 0);
    const free = Math.max(0, Math.min(total, Number(osModule.freemem()) || 0));
    const cpus = Array.isArray(osModule.cpus()) ? osModule.cpus().length : 0;
    let disk = null;
    if (typeof fsModule.statfs === "function") {
        try {
            const stats = await fsModule.statfs(osModule.homedir());
            const blockSize = Number(stats.bsize) || 0;
            const blocks = Number(stats.blocks) || 0;
            const available = Number(stats.bavail) || 0;
            disk = { totalBytes: Math.max(0, blockSize * blocks), availableBytes: Math.max(0, blockSize * available) };
        } catch (_) { disk = null; }
    }
    const memoryPercentFree = total ? Math.round((free / total) * 100) : null;
    const ollama = await checkLocalOllama({ baseUrl: ollamaUrl, fetchImpl });
    const recommendations = [];
    if (ollama.configured && !ollama.reachable) recommendations.push("The configured local Ollama endpoint did not respond; queued AI work will wait until it is available.");
    if (memoryPercentFree !== null && memoryPercentFree < 10) recommendations.push("Available memory is low; close unused applications before running a local model.");
    if (cpus > 0 && cpus < 4) recommendations.push("This computer has fewer than four logical CPU cores; large local models may be slow.");
    if (cpuUsagePercent !== null && cpuUsagePercent >= 90) recommendations.push("CPU use was at least 90% during the brief health sample; local model responses may be slower.");
    if (disk && disk.totalBytes > 0 && disk.availableBytes / disk.totalBytes < 0.1) recommendations.push("Available disk space is below 10%; check storage before downloading models.");
    return {
        collectedAt: new Date(now()).toISOString(),
        host: { platform: String(osModule.platform()), release: String(osModule.release()), architecture: String(osModule.arch()), logicalCores: cpus, cpuUsagePercent, uptimeSeconds: Math.floor(Math.max(0, Number(osModule.uptime()) || 0)) },
        memory: { totalBytes: total, availableBytes: free, availablePercent: memoryPercentFree },
        disk,
        localModelServer: ollama,
        recommendations,
        scope: "Local host metrics only. No files, installed applications, processes, network devices, or personal identifiers are enumerated.",
    };
}
module.exports = { collectHostDiagnostics, checkLocalOllama, sampleCpuUsage };
