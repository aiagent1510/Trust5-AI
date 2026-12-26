# Stop Trust5 helper, local AI router and Companion processes that run from a
# Trust5 folder. The installer, uninstaller and setup script call this before
# replacing or restarting files. Processes from this folder are stopped,
# including runtime\node\node.exe. Listeners on the Trust5 helper and Companion
# ports are stopped too, because an old copy from another folder can hold a
# port and block the new helper. Other Node.js programs are left alone.
param(
    [string]$Folder = (Join-Path $env:LOCALAPPDATA "Trust5")
)

$ErrorActionPreference = "SilentlyContinue"
$target = [System.IO.Path]::GetFullPath($Folder).TrimEnd("\")
if (-not $target) { return }
$prefix = $target + "\"
$ports = @(47800, 43127)
$pattern = "service[\\/]server\.mjs|service[\\/]startup-wrapper\.mjs|trust5-companion[\\/]src[\\/]server\.js|start-local-ai\.mjs|free-llm-router[\\/]bin[\\/]free-llm\.js|free-llm[\\/]app[\\/]router[\\/]bin[\\/]free-llm\.js|free-llm[\\/]bin[\\/]free-llm\.js|ngrok[\\/]ngrok\.exe|Scan-Trust5\.cmd|Run-Helper-Hidden\.vbs|Run-Scan-Hidden\.vbs"

function Get-Trust5ProcessIds {
    $ids = @()
    try {
        Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='wscript.exe' OR Name='ngrok.exe' OR Name='cmd.exe'" | ForEach-Object {
            $exe = [string]$_.ExecutablePath
            $cmd = [string]$_.CommandLine
            $inFolder = $exe -and $exe.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
            # Match the Trust5 command pattern anywhere, so an old helper or
            # Companion left running from another folder cannot hold a port.
            $fromFolder = $cmd -and $cmd -match $pattern
            if ($inFolder -or $fromFolder) { $ids += [int]$_.ProcessId }
        }
    } catch { }
    # Also check process paths directly, in case WMI is not available.
    Get-Process -Name node,ngrok,wscript -ErrorAction SilentlyContinue | ForEach-Object {
        $exe = ""
        try { $exe = $_.Path } catch { }
        if ($exe -and $exe.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { $ids += $_.Id }
    }
    return @($ids | Select-Object -Unique)
}

function Test-FileLocked([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try {
        $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $stream.Close()
        return $false
    } catch { return $true }
}

function Get-PortListenerIds {
    $ids = @()
    try {
        foreach ($conn in @(Get-NetTCPConnection -State Listen -ErrorAction Stop)) {
            $port = [int]$conn.LocalPort
            $ownerPid = [int]$conn.OwningProcess
            if (($ports -contains $port) -and ($ownerPid -gt 0)) { $ids += $ownerPid }
        }
    } catch {
        # Older Windows builds may not have Get-NetTCPConnection. Use netstat.
        try {
            $lines = @(& "$env:SystemRoot\System32\netstat.exe" -ano -p tcp 2>$null)
            foreach ($line in $lines) {
                if ([string]$line -match '^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$') {
                    $port = [int]$Matches[1]
                    $ownerPid = [int]$Matches[2]
                    if (($ports -contains $port) -and ($ownerPid -gt 0)) { $ids += $ownerPid }
                }
            }
        } catch { }
    }
    return @($ids | Select-Object -Unique)
}

# Stop, then wait for Windows to release runtime\node\node.exe and the ports.
$nodePath = Join-Path $target "runtime\node\node.exe"
for ($i = 0; $i -lt 40; $i++) {
    $listenerIds = @(Get-PortListenerIds)
    $ids = @()
    $ids += @(Get-Trust5ProcessIds)
    $ids += $listenerIds
    $ids = @($ids | Where-Object { $_ -and ($_ -ne $PID) } | Select-Object -Unique)
    if ($ids.Count -eq 0) {
        # No Trust5 process is left. Wait until Windows or antivirus frees
        # node.exe, so the installer can replace it without a Retry prompt.
        if (-not (Test-FileLocked $nodePath)) { break }
        Start-Sleep -Milliseconds 250
        continue
    }
    foreach ($processId in $ids) {
        $proc = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if (-not $proc) { continue }
        $name = [string]$proc.ProcessName
        $path = ""
        $cmd = ""
        try { $path = [string]$proc.Path } catch { }
        try { $cmd = [string](Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue).CommandLine } catch { }
        $inFolder = $path -and $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
        $trust5Cmd = $cmd -and (($cmd -match $pattern) -or ($cmd -match "Trust5"))
        # A node.exe listener on a Trust5 port is an old Trust5 helper or
        # Companion, even when its command line does not name the Trust5 folder.
        $portOwner = ($name -eq "node") -and ($listenerIds -contains $processId)
        if ($inFolder -or $trust5Cmd -or $portOwner) {
            Write-Output ("Stopping Trust5 process {0} ({1})" -f $processId, $name)
            Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
        }
    }
    Start-Sleep -Milliseconds 250
}
Start-Sleep -Milliseconds 300
