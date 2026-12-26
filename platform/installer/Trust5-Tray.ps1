# Trust5 tray icon. Shows local status and opens the desktop app, Companion
# or diagnostics. Runs in the user's session; loopback health checks only.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = "SilentlyContinue"

$Root = if ($env:TRUST5_INSTALL_DIR) { $env:TRUST5_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Trust5" }
$DesktopCmd = Join-Path $Root "platform\installer\Trust5-Desktop.cmd"
$ScanCmd = Join-Path $Root "Scan-Trust5.cmd"
$StartupCmd = Join-Path $Root "Trust5-Startup.cmd"
$DataDir = if ($env:TRUST5_DESKTOP_DATA) { $env:TRUST5_DESKTOP_DATA } else { Join-Path $Root "desktop" }
$HelperPort = if ($env:TRUST5_PORT) { $env:TRUST5_PORT } else { "47800" }
$CompanionPort = if ($env:TRUST5_COMPANION_PORT) { $env:TRUST5_COMPANION_PORT } else { "43127" }
$LocalPort = if ($env:TRUST5_LOCAL_PORT) { $env:TRUST5_LOCAL_PORT } else { "47801" }

function Test-Url([string]$Url) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}

function Get-StatusText {
    $helper = Test-Url "http://127.0.0.1:$HelperPort/health"
    $companion = Test-Url "http://127.0.0.1:$CompanionPort/v1/health"
    $local = Test-Url "http://127.0.0.1:$LocalPort/health"
    $extId = ""
    $idFile = Join-Path $env:APPDATA "TrustFive\extension-id.txt"
    if (-not (Test-Path -LiteralPath $idFile)) { $idFile = Join-Path $Root ".service-data\extension-id.txt" }
    if (Test-Path -LiteralPath $idFile) { $extId = (Get-Content -LiteralPath $idFile -Raw).Trim() }
    $ext = if ($extId -match "^[a-p]{32}$") { "paired" } else { "not paired yet" }
    return "Helper: $(if ($helper) {'running'} else {'offline'})`nCompanion: $(if ($companion) {'connected'} else {'offline'})`nLocal AI: $(if ($local) {'ready'} else {'stopped or not installed'})`nChrome extension: $ext"
}

$notify = New-Object System.Windows.Forms.NotifyIcon
$iconPath = Join-Path $Root "icons\icon48.png"
try {
    if (Test-Path -LiteralPath $iconPath) {
        $bmp = New-Object System.Drawing.Bitmap $iconPath
        $notify.Icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
    } else { $notify.Icon = [System.Drawing.SystemIcons]::Application }
} catch { $notify.Icon = [System.Drawing.SystemIcons]::Application }
$notify.Text = "Trust5"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
function Add-Item([string]$Text, [scriptblock]$Action) {
    $item = New-Object System.Windows.Forms.ToolStripMenuItem $Text
    $item.Add_Click($Action)
    [void]$menu.Items.Add($item)
}
Add-Item "Open Trust5" {
    if (Test-Path -LiteralPath $DesktopCmd) { Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$DesktopCmd`"" -WindowStyle Hidden } else { Start-Process "http://127.0.0.1:47810/" }
}
Add-Item "Trust5 Scan" {
    if (Test-Path -LiteralPath $ScanCmd) { Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$ScanCmd`"" -WindowStyle Hidden }
}
Add-Item "Start Companion" {
    if (-not (Test-Path -LiteralPath $StartupCmd)) {
        $wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
        $vbs = Join-Path $Root "Run-Helper-Hidden.vbs"
        if (Test-Path -LiteralPath $vbs) { Start-Process -FilePath $wscript -ArgumentList "`"$vbs`"" -WindowStyle Hidden }
    } else { Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$StartupCmd`"" -WindowStyle Hidden }
}
Add-Item "Show status" { $notify.ShowBalloonTip(5000, "Trust5 status", (Get-StatusText), [System.Windows.Forms.ToolTipIcon]::Info) }
Add-Item "Open desktop data folder" { Start-Process "explorer.exe" -ArgumentList "`"$DataDir`"" }
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
Add-Item "Exit Trust5 tray" { $notify.Visible = $false; $notify.Dispose(); [System.Windows.Forms.Application]::Exit() }
$notify.ContextMenuStrip = $menu
$notify.Add_DoubleClick({ if (Test-Path -LiteralPath $DesktopCmd) { Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$DesktopCmd`"" -WindowStyle Hidden } })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 30000
$timer.Add_Tick({
    $helper = Test-Url "http://127.0.0.1:$HelperPort/health"
    $notify.Text = if ($helper) { "Trust5 - Companion running" } else { "Trust5 - Companion offline" }
})
$timer.Start()
$notify.ShowBalloonTip(3000, "Trust5", "Trust5 is running in the background. Double-click to open.", [System.Windows.Forms.ToolTipIcon]::Info)
[System.Windows.Forms.Application]::Run()
