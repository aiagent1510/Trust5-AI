"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const execFileAsync = promisify(execFile);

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
$battery=$null
$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
if ($b) {
  $charge=$null
  if ($b.EstimatedChargeRemaining -ne $null) { $charge=[int]$b.EstimatedChargeRemaining }
  $battery=[pscustomobject]@{ name=$b.Name; chargePercent=$charge; status=[int]$b.BatteryStatus }
}
[pscustomobject]@{ volumes=$volumes; physicalDisks=$disks; storageDevices=$storageDevices; gpus=$gpus; battery=$battery } | ConvertTo-Json -Compress -Depth 4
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
                battery: parsed.battery || null,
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

module.exports = { scanStorage, WINDOWS_STORAGE_SCRIPT };
