"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const execFileAsync = promisify(execFile);

async function readGpuTelemetry() {
    try {
        const { stdout } = await execFileAsync("nvidia-smi", [
            "--query-gpu=name,temperature.gpu,memory.total,memory.used,driver_version",
            "--format=csv,noheader,nounits"
        ], { timeout: 2500, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 });
        return String(stdout || "").trim().split(/\r?\n/).filter(Boolean).slice(0, 8).map((line) => {
            const p = line.split(",").map((x) => x.trim());
            const number = (value) => value && value !== "[N/A]" && Number.isFinite(Number(value)) ? Number(value) : null;
            return { name: p[0] || "Unknown", temperatureC: number(p[1]), memoryTotalMiB: number(p[2]), memoryUsedMiB: number(p[3]), driverVersion: p[4] || null };
        });
    } catch (_) { return []; }
}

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
    $size=0L; $temperature=$null; $smart=[ordered]@{}
    if ($_.Size) { $size=[int64]$_.Size }
    try {
      $counter=$_ | Get-StorageReliabilityCounter -ErrorAction Stop
      foreach ($key in @('Temperature','TemperatureMax','Wear','PowerOnHours','ReadErrorsTotal','ReadErrorsUncorrected','WriteErrorsTotal','WriteErrorsUncorrected','StartStopCycleCount','LoadUnloadCycleCount')) {
        $value=$counter.$key
        if ($null -ne $value) { $smart[$key]=$value }
      }
      if ($counter.Temperature -ne $null) { $temperature=[int]$counter.Temperature }
    } catch {}
    [pscustomobject]@{ model=$_.FriendlyName; healthStatus=[string]$_.HealthStatus; operationalStatus=(@($_.OperationalStatus) -join ','); mediaType=[string]$_.MediaType; sizeBytes=$size; temperatureC=$temperature; reliability=$smart }
  })
} catch {}
$gpus=@()
try {
  $gpus=@(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object {
    [pscustomobject]@{ name=$_.Name; driverVersion=$_.DriverVersion; videoProcessor=$_.VideoProcessor; status=$_.Status; adapterRamBytes=$_.AdapterRAM }
  })
} catch {}
$eventHealth=[ordered]@{ available=$false; windowDays=7; critical=0; error=0; latest=@() }
try {
  $events=@(Get-WinEvent -FilterHashtable @{LogName='System'; Level=1,2; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 500 -ErrorAction Stop)
  $eventHealth.available=$true
  $eventHealth.critical=@($events | Where-Object {$_.Level -eq 1}).Count
  $eventHealth.error=@($events | Where-Object {$_.Level -eq 2}).Count
  $eventHealth.latest=@($events | Select-Object -First 10 | ForEach-Object {
    $message=([string]$_.Message -replace '[\r\n]+',' ')
    if ($message.Length -gt 240) { $message=$message.Substring(0,240) }
    [pscustomobject]@{timeUtc=$_.TimeCreated.ToUniversalTime().ToString('o'); provider=$_.ProviderName; eventId=$_.Id; level=[int]$_.Level; message=$message}
  })
} catch {}
$battery=$null
$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
if ($b) {
  $charge=$null
  if ($b.EstimatedChargeRemaining -ne $null) { $charge=[int]$b.EstimatedChargeRemaining }
  $battery=[pscustomobject]@{ name=$b.Name; chargePercent=$charge; status=[int]$b.BatteryStatus }
}
[pscustomobject]@{ volumes=$volumes; physicalDisks=$disks; storageDevices=$storageDevices; gpus=$gpus; battery=$battery; eventHealth=$eventHealth } | ConvertTo-Json -Compress -Depth 6
`;

function emptyStorage(available = false) {
    return { available, volumes: [], physicalDisks: [], storageDevices: [], gpus: [], battery: null, eventHealth: { available: false, critical: 0, error: 0, latest: [] }, gpuTelemetry: [] };
}
async function scanStorage() {
    if (process.platform === "win32") {
        try {
            const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_STORAGE_SCRIPT], {
                timeout: 12000, maxBuffer: 256 * 1024, windowsHide: true, encoding: "utf8",
            });
            const parsed = JSON.parse(String(stdout || "").trim());
            const asArray = (value) => Array.isArray(value) ? value : value ? [value] : [];
            return {
                available: true,
                volumes: asArray(parsed.volumes),
                physicalDisks: asArray(parsed.physicalDisks),
                storageDevices: asArray(parsed.storageDevices),
                gpus: asArray(parsed.gpus),
                battery: parsed.battery || null,
                eventHealth: parsed.eventHealth || { available: false, critical: 0, error: 0, latest: [] },
                gpuTelemetry: await readGpuTelemetry(),
            };
        } catch (_) { return emptyStorage(false); }
    }
    try {
        const stats = await fs.statfs("/");
        return { ...emptyStorage(true), volumes: [{ device: "/", label: "Root filesystem", sizeBytes: stats.bsize * stats.blocks, freeBytes: stats.bsize * stats.bavail }] };
    } catch (_) { return emptyStorage(false); }
}
module.exports = { scanStorage, readGpuTelemetry, WINDOWS_STORAGE_SCRIPT };
