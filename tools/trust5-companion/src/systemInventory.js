"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const execFileAsync = promisify(execFile);\n\nasync function readGpuTelemetry() {\n    try {\n        const { stdout } = await execFileAsync("nvidia-smi", ["--query-gpu=name,temperature.gpu,memory.total,memory.used,driver_version", "--format=csv,noheader,nounits"], { timeout: 2500, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 });\n        return String(stdout || "").trim().split(/\\r?\\n/).filter(Boolean).slice(0, 8).map((line) => {\n            const p = line.split(",").map((x) => x.trim());\n            return { name: p[0] || "Unknown", temperatureC: Number.isFinite(Number(p[1])) ? Number(p[1]) : null, memoryTotalMiB: Number.isFinite(Number(p[2])) ? Number(p[2]) : null, memoryUsedMiB: Number.isFinite(Number(p[3])) ? Number(p[3]) : null, driverVersion: p[4] || null };\n        });\n    } catch (_) { return []; }\n}

const WINDOWS_STORAGE_SCRIPT = String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  $size=0L; $free=0L
  if ($_.Size) { $size=[int64]$_.Size }
  if ($_.FreeSpace) { $free=[int64]$_.FreeSpace }
  [pscustomobject]@{ device=$_.DeviceID; label=$_.VolumeName; sizeBytes=$size; freeBytes=$free }
})
$disks = @(Get-CimInstance Win32_DiskDrive | ForEach-Object {
  $size=0L
  if ($_.Size) { $size=[int64]$_.Size }
  [pscustomobject]@{ model=$_.Model; interface=$_.InterfaceType; mediaType=$_.MediaType; status=$_.Status; sizeBytes=$size }
})
$storageDevices=@()
try {
  $storageDevices=@(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {
    $size=0L; $temperature=$null
    if ($_.Size) { $size=[int64]$_.Size }
    try {
      $counter=$_ | Get-StorageReliabilityCounter -ErrorAction Stop
      if ($counter.Temperature -ne $null) { $temperature=[int]$counter.Temperature }
    } catch {}
    [pscustomobject]@{ model=$_.FriendlyName; healthStatus=[string]$_.HealthStatus; operationalStatus=(@($_.OperationalStatus) -join ','); mediaType=[string]$_.MediaType; sizeBytes=$size; temperatureC=$temperature }
  })
} catch {}
$gpus=@()
try {
  $gpus=@(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object {
    [pscustomobject]@{ name=$_.Name; driverVersion=$_.DriverVersion; videoProcessor=$_.VideoProcessor; status=$_.Status }
  })
} catch {}
$eventHealth=[ordered]@{ windowDays=7; critical=0; error=0; latest=@() }
try {
  $events=@(Get-WinEvent -FilterHashtable @{LogName='System'; Level=1,2; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 500 -ErrorAction Stop)
  $eventHealth.critical=@($events | Where-Object {$_.Level -eq 1}).Count
  $eventHealth.error=@($events | Where-Object {$_.Level -eq 2}).Count
  $eventHealth.latest=@($events | Select-Object -First 10 | ForEach-Object {[pscustomobject]@{timeUtc=$_.TimeCreated.ToUniversalTime().ToString('o'); provider=$_.ProviderName; eventId=$_.Id; level=[int]$_.Level; message=([string]$_.Message -replace '[\r\n]+',' ').Substring(0,[Math]::Min(240,([string]$_.Message -replace '[\r\n]+',' ').Length))}})
} catch {}
$battery=$null
$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
if ($b) {
  $charge=$null
  if ($b.EstimatedChargeRemaining -ne $null) { $charge=[int]$b.EstimatedChargeRemaining }
  $battery=[pscustomobject]@{ name=$b.Name; chargePercent=$charge; status=[int]$b.BatteryStatus }
}
[pscustomobject]@{ volumes=$volumes; physicalDisks=$disks; storageDevices=$storageDevices; gpus=$gpus; battery=$battery; eventHealth=$eventHealth } | ConvertTo-Json -Compress -Depth 4
`;

async function scanStorage() {
    if (process.platform === "win32") {
        try {
            const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_STORAGE_SCRIPT], {
                timeout: 8000,
                maxBuffer: 128 * 1024,
                windowsHide: true,
                encoding: "utf8",
            });
            const parsed = JSON.parse(String(stdout || "").trim());
            const asArray = (value) => Array.isArray(value) ? value : value ? [value] : [];
            return {
                available: true,
                volumes: asArray(parsed.volumes),
                physicalDisks: asArray(parsed.physicalDisks),
                storageDevices: asArray(parsed.storageDevices),
                gpus: asArray(parsed.gpus),
                battery: parsed.battery || null,\n                eventHealth: parsed.eventHealth || { available: false, critical: 0, error: 0, latest: [] },\n                gpuTelemetry: await readGpuTelemetry(),
            };
        } catch (_) {
            return { available: false, volumes: [], physicalDisks: [], storageDevices: [], gpus: [], battery: null };
        }
    }
    try {
        const stats = await fs.statfs("/");
        return {
            available: true,
            volumes: [{ device: "/", label: "Root filesystem", sizeBytes: stats.bsize * stats.blocks, freeBytes: stats.bsize * stats.bavail }],
            physicalDisks: [],
            storageDevices: [],
            gpus: [],
            battery: null,
        };
    } catch (_) {
        return { available: false, volumes: [], physicalDisks: [], storageDevices: [], gpus: [], battery: null };
    }
}

module.exports = { scanStorage, readGpuTelemetry, WINDOWS_STORAGE_SCRIPT };
