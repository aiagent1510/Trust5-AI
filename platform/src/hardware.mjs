// Trust5 hardware detection. Zero npm dependencies.
// Windows uses one read-only PowerShell CIM query. Linux/macOS use native
// probes. Pure parsers are exported so tests can run on any platform.

import os from "node:os";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";

export const WINDOWS_PROBE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{ name = [string]$_.Name; adapterRam = [int64]$_.AdapterRAM; driver = [string]$_.DriverVersion }
})
$systemDrive = ($env:SystemDrive + '\')
$disk = Get-PSDrive -Name ($env:SystemDrive.TrimEnd(':')) | Select-Object -First 1
$nvidia = @()
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
  $lines = & $smi.Source --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits 2>$null
  foreach ($line in $lines) {
    $parts = $line -split ','
    if ($parts.Count -ge 2) {
      $nvidia += @{ name = $parts[0].Trim(); vramMB = [int64]$parts[1].Trim(); driver = ($parts[2..($parts.Count-1)] -join ',').Trim() }
    }
  }
}
@{
  platform = 'win32'
  osName = [string]$os.Caption
  osVersion = [string]$os.Version
  osBuild = [string]$os.BuildNumber
  hostname = [string]$env:COMPUTERNAME
  architecture = [string]$env:PROCESSOR_ARCHITECTURE
  cpuModel = ([string]$cpu.Name).Trim()
  cpuCores = [int]$cpu.NumberOfCores
  cpuLogical = [int]$cpu.NumberOfLogicalProcessors
  ramBytes = [int64]$os.TotalVisibleMemorySize * 1024
  gpus = $gpus
  nvidia = $nvidia
  diskFreeBytes = [int64]$disk.Free
  diskTotalBytes = [int64]($disk.Used + $disk.Free)
} | ConvertTo-Json -Depth 5 -Compress
`;

export function parseWindowsProbe(text) {
  const raw = JSON.parse(String(text || "").trim());
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const gpus = [];
  for (const g of list(raw.gpus)) {
    const name = String(g && g.name || "").trim();
    if (!name) continue;
    gpus.push({
      name,
      vendor: gpuVendor(name),
      vramBytes: Number(g && g.adapterRam) > 0 ? Number(g.adapterRam) : 0,
      driver: String(g && g.driver || ""),
    });
  }
  for (const n of list(raw.nvidia)) {
    const name = String(n && n.name || "NVIDIA GPU").trim();
    const vram = Number(n && n.vramMB) > 0 ? Number(n.vramMB) * 1024 * 1024 : 0;
    const existing = gpus.find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.vramBytes = Math.max(existing.vramBytes, vram);
      existing.cuda = true;
    } else {
      gpus.push({ name, vendor: "nvidia", vramBytes: vram, driver: String(n && n.driver || ""), cuda: true });
    }
  }
  return finalize({
    platform: "win32",
    osName: String(raw.osName || "Windows").trim(),
    osVersion: String(raw.osVersion || ""),
    osBuild: String(raw.osBuild || ""),
    hostname: String(raw.hostname || ""),
    architecture: String(raw.architecture || ""),
    cpuModel: String(raw.cpuModel || "").trim() || "Unknown CPU",
    cpuCores: Number(raw.cpuCores) || 0,
    cpuLogical: Number(raw.cpuLogical) || Number(raw.cpuCores) || 0,
    ramBytes: Number(raw.ramBytes) || 0,
    gpus,
    diskFreeBytes: Number(raw.diskFreeBytes) || 0,
    diskTotalBytes: Number(raw.diskTotalBytes) || 0,
  });
}

function gpuVendor(name) {
  const n = String(name || "").toLowerCase();
  if (/\b(nvidia|geforce|quadro|rtx|gtx)\b/.test(n)) return "nvidia";
  if (/\b(amd|radeon|firepro)\b/.test(n)) return "amd";
  if (/\b(intel|iris|uhd|arc)\b/.test(n)) return "intel";
  return "unknown";
}

export function parseLinuxMeminfo(text) {
  const m = /^MemTotal:\s+(\d+)\s+kB/m.exec(String(text || ""));
  return m ? Number(m[1]) * 1024 : 0;
}

export function parseLinuxCpuinfo(text) {
  const src = String(text || "");
  const model = /^model name\s*:\s*(.+)$/m.exec(src) || /^Hardware\s*:\s*(.+)$/m.exec(src);
  const cores = [...src.matchAll(/^core id\s*:\s*(\d+)$/gm)].map((m) => m[1]);
  return { cpuModel: model ? model[1].trim() : "", cpuCores: new Set(cores).size || os.cpus().length || 0 };
}

export function parseNvidiaSmi(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.split(",").map((x) => x.trim()))
    .filter((p) => p.length >= 2 && p[0])
    .map((p) => ({
      name: p[0],
      vendor: "nvidia",
      vramBytes: Math.round(Number(p[1]) * 1024 * 1024) || 0,
      cuda: true,
      driver: p.slice(2).join(", "),
    }));
}

function finalize(hw) {
  const gpus = (hw.gpus || []).map((g) => {
    const vendor = g.vendor && g.vendor !== "unknown" ? g.vendor : gpuVendor(g.name);
    return { ...g, vendor, cuda: !!(g.cuda || vendor === "nvidia"), rocm: vendor === "amd" };
  });
  const cuda = gpus.some((g) => g.vendor === "nvidia" || g.cuda);
  const amd = gpus.some((g) => g.vendor === "amd" || g.rocm);
  const vramBytes = gpus.reduce((n, g) => Math.max(n, Number(g.vramBytes) || 0), 0);
  return {
    schemaVersion: 1,
    platform: hw.platform,
    osName: hw.osName || "",
    osVersion: hw.osVersion || "",
    osBuild: hw.osBuild || "",
    hostname: hw.hostname || os.hostname(),
    architecture: hw.architecture || os.arch(),
    cpu: { model: hw.cpuModel || "Unknown CPU", cores: hw.cpuCores || 0, logical: hw.cpuLogical || hw.cpuCores || 0 },
    ramBytes: hw.ramBytes || 0,
    gpus,
    gpu: gpus.length
      ? { name: gpus.slice().sort((a, b) => b.vramBytes - a.vramBytes)[0].name, vramBytes, vendor: gpus.slice().sort((a, b) => b.vramBytes - a.vramBytes)[0].vendor }
      : { name: "", vramBytes: 0, vendor: "none" },
    cuda,
    amd,
    cpuOnly: !cuda && !amd,
    diskFreeBytes: hw.diskFreeBytes || 0,
    diskTotalBytes: hw.diskTotalBytes || 0,
    detectedAt: new Date().toISOString(),
  };
}

function detectLinux(exec) {
  const inputs = { platform: "linux", osName: "Linux" };
  try {
    inputs.osVersion = readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1] || os.release();
  } catch { /* keep empty */ }
  try {
    const cpu = parseLinuxCpuinfo(readFileSync("/proc/cpuinfo", "utf8"));
    inputs.cpuModel = cpu.cpuModel;
    inputs.cpuCores = cpu.cpuCores;
    inputs.cpuLogical = os.cpus().length;
  } catch { /* keep defaults */ }
  try { inputs.ramBytes = parseLinuxMeminfo(readFileSync("/proc/meminfo", "utf8")); } catch { /* keep 0 */ }
  try {
    const st = statfsSync("/");
    inputs.diskFreeBytes = st.bavail * st.bsize;
    inputs.diskTotalBytes = st.blocks * st.bsize;
  } catch { /* keep 0 */ }
  let gpus = [];
  try {
    const out = exec("nvidia-smi", ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"], { timeout: 4000, encoding: "utf8", windowsHide: true });
    gpus = parseNvidiaSmi(out);
  } catch { /* no NVIDIA GPU or tool */ }
  inputs.gpus = gpus;
  return finalize(inputs);
}

function detectMac(exec) {
  const run = (cmd, args) => { try { return String(exec(cmd, args, { timeout: 4000, encoding: "utf8" }) || "").trim(); } catch { return ""; } };
  const brand = run("sysctl", ["-n", "machdep.cpu.brand_string"]);
  const ram = Number(run("sysctl", ["-n", "hw.memsize"])) || 0;
  const cores = Number(run("sysctl", ["-n", "hw.physicalcpu"])) || os.cpus().length;
  return finalize({
    platform: "darwin",
    osName: "macOS",
    osVersion: run("sw_vers", ["-productVersion"]),
    hostname: os.hostname(),
    architecture: os.arch(),
    cpuModel: brand || "Apple Silicon",
    cpuCores: cores,
    cpuLogical: os.cpus().length,
    ramBytes: ram,
    gpus: /apple/i.test(brand) ? [{ name: "Apple GPU", vendor: "apple", vramBytes: 0 }] : [],
    diskFreeBytes: 0,
    diskTotalBytes: 0,
  });
}

export function detectHardware({ platform = process.platform, exec = execFileSync } = {}) {
  try {
    if (platform === "win32") {
      const out = exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_PROBE_SCRIPT], {
        timeout: 15000, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024,
      });
      return parseWindowsProbe(out);
    }
    if (platform === "darwin") return detectMac(exec);
    return detectLinux(exec);
  } catch (e) {
    return finalize({ platform, osName: platform, cpuModel: os.cpus()[0]?.model || "Unknown CPU", cpuCores: os.cpus().length, cpuLogical: os.cpus().length, ramBytes: os.totalmem(), diskFreeBytes: 0, diskTotalBytes: 0, hostname: os.hostname(), architecture: os.arch() });
  }
}

export function describeHardware(hw) {
  const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  const lines = [
    `${hw.osName} ${hw.osVersion} (${hw.platform})`,
    `CPU: ${hw.cpu.model}, ${hw.cpu.cores} cores / ${hw.cpu.logical} threads`,
    `RAM: ${gb(hw.ramBytes)}`,
    hw.gpu.name ? `GPU: ${hw.gpu.name} (${hw.gpu.vramBytes ? gb(hw.gpu.vramBytes) + " VRAM" : "shared memory"})` : "GPU: none found",
    `Acceleration: ${hw.cuda ? "NVIDIA CUDA" : hw.amd ? "AMD" : "CPU only"}`,
    hw.diskFreeBytes ? `Disk free: ${gb(hw.diskFreeBytes)}` : "Disk free: unknown",
  ];
  return lines;
}

export function probeWindowsScriptForTests() {
  if (!existsSync(new URL(import.meta.url))) throw new Error("unreachable");
  return WINDOWS_PROBE_SCRIPT;
}
