$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = "Trust5 Windows Companion"
$extensionId = Read-Host "Enter the Trust5 Chrome extension ID (32 letters a-p), or leave blank to configure later"
if (-not [string]::IsNullOrWhiteSpace($extensionId)) {
    $extensionId = $extensionId.Trim()
    if ($extensionId -notmatch "^[a-p]{32}$") { throw "Invalid Chrome extension ID. It must be 32 characters using letters a through p." }
    [Environment]::SetEnvironmentVariable("TRUST5_EXTENSION_ID", $extensionId, "User")
    Write-Host "Chrome extension origin allowlist configured."
} else {
    Write-Warning "No extension ID configured. Browser-origin requests will be rejected until TRUST5_EXTENSION_ID is set and the Companion is restarted."
}
$token = [Environment]::GetEnvironmentVariable("TRUST5_COMPANION_TOKEN", "User")
if ([string]::IsNullOrWhiteSpace($token) -or $token.Length -lt 32) {
    $bytes = New-Object byte[] 32
    $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = ([BitConverter]::ToString($bytes)).Replace("-", "").ToLowerInvariant()
    [Environment]::SetEnvironmentVariable("TRUST5_COMPANION_TOKEN", $token, "User")
}
$endpoint = Read-Host "OpenAI-compatible model endpoint [http://127.0.0.1:11434/v1]"
if ([string]::IsNullOrWhiteSpace($endpoint)) { $endpoint = "http://127.0.0.1:11434/v1" }
if ($endpoint -notmatch "^https?://") { throw "The model endpoint must use HTTP or HTTPS." }
[Environment]::SetEnvironmentVariable("TRUST5_AI_BASE_URL", $endpoint.Trim(), "User")
$model = Read-Host "Local Ollama model name (leave blank to configure later)"
if (-not [string]::IsNullOrWhiteSpace($model)) {
    [Environment]::SetEnvironmentVariable("TRUST5_AI_MODEL", $model.Trim(), "User")
} else {
    Write-Warning "No model selected. The worker will stay disabled until TRUST5_AI_MODEL is configured."
}
$autoStart = Read-Host "Automatically start the background task worker at Windows logon? This can process queued tasks and use model/API credits. (Y/n)"
if ([string]::IsNullOrWhiteSpace($autoStart) -or $autoStart -match "^(y|yes)$") {
    [Environment]::SetEnvironmentVariable("TRUST5_AUTO_START_WORKER", "1", "User")
    Write-Host "Background worker will auto-start at Windows logon when the model is configured."
} else {
    [Environment]::SetEnvironmentVariable("TRUST5_AUTO_START_WORKER", "0", "User")
    Write-Host "Background worker will require manual start from Trust5."
}
$workspaceRoots = Read-Host "Approved workspace folder paths separated by semicolons (optional)"
if (-not [string]::IsNullOrWhiteSpace($workspaceRoots)) {
    $validRoots = @($workspaceRoots.Split(";") | ForEach-Object { $_.Trim() } | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) })
    if ($validRoots.Count -eq 0) { throw "None of the workspace folders exist. No workspace access was configured." }
    [Environment]::SetEnvironmentVariable("TRUST5_WORKSPACE_ROOTS", ($validRoots -join ";"), "User")
    Write-Host ("Configured " + $validRoots.Count + " approved workspace folder(s).")
}
Write-Host "A local API token has been generated and stored in your Windows user environment."
Write-Host "PAIRING TOKEN (copy into Trust5 Settings > Windows Companion):" -ForegroundColor Yellow
Write-Host $token -ForegroundColor Yellow
Write-Warning "The pairing token is sensitive. Do not share it or paste it into chats."
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $root "src\server.js") + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Trust5 local companion runtime" -Force | Out-Null
Write-Host "Installed scheduled startup task: $taskName"
Write-Host "Sign out and back in, or start the task from Task Scheduler."
