const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const MAX_HOSTS = 25;
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const REMOTE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$c=Get-CimInstance Win32_Processor | Select-Object -First 1",
  "$m=Get-CimInstance Win32_ComputerSystem",
  "$o=Get-CimInstance Win32_OperatingSystem",
  "$v=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $size=0L; $free=0L; if($_.Size){$size=[int64]$_.Size}; if($_.FreeSpace){$free=[int64]$_.FreeSpace}; [pscustomobject]@{device=$_.DeviceID;label=$_.VolumeName;sizeBytes=$size;freeBytes=$free} })",
  "$d=@(Get-CimInstance Win32_DiskDrive | ForEach-Object { $size=0L; if($_.Size){$size=[int64]$_.Size}; [pscustomobject]@{model=$_.Model;interface=$_.InterfaceType;mediaType=$_.MediaType;status=$_.Status;sizeBytes=$size} })",
  "$s=@(); try {$s=@(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {$size=0L;$temp=$null;$rel=[ordered]@{};if($_.Size){$size=[int64]$_.Size};try{$counter=$_ | Get-StorageReliabilityCounter -ErrorAction Stop;foreach($key in @('Temperature','TemperatureMax','Wear','PowerOnHours','ReadErrorsTotal','ReadErrorsUncorrected','WriteErrorsTotal','WriteErrorsUncorrected','StartStopCycleCount','LoadUnloadCycleCount')){$value=$counter.$key;if($null -ne $value){$rel[$key]=$value}};if($counter.Temperature -ne $null){$temp=[int]$counter.Temperature}}catch{};[pscustomobject]@{model=$_.FriendlyName;healthStatus=[string]$_.HealthStatus;operationalStatus=(@($_.OperationalStatus) -join ',');mediaType=[string]$_.MediaType;sizeBytes=$size;temperatureC=$temp;reliability=$rel}})}catch{}",
  "$g=@(); try {$g=@(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object {[pscustomobject]@{name=$_.Name;driverVersion=$_.DriverVersion;videoProcessor=$_.VideoProcessor;status=$_.Status;adapterRamBytes=$_.AdapterRAM}})}catch{}",
  "$gt=@(); try {$raw=& nvidia-smi --query-gpu=name,temperature.gpu,memory.total,memory.used,driver_version --format=csv,noheader,nounits 2>$null; foreach($line in $raw){$p=[string]$line -split ',';if($p.Count -ge 5){$temp=$null;$total=$null;$used=$null;try{$temp=[double]$p[1].Trim()}catch{};try{$total=[double]$p[2].Trim()}catch{};try{$used=[double]$p[3].Trim()}catch{};$gt+= [pscustomobject]@{name=$p[0].Trim();temperatureC=$temp;memoryTotalMiB=$total;memoryUsedMiB=$used;driverVersion=$p[4].Trim()}}}}catch{}",
  "$eh=[ordered]@{available=$false;windowDays=7;critical=0;error=0;latest=@()};try{$ev=@(Get-WinEvent -FilterHashtable @{LogName='System';Level=1,2;StartTime=(Get-Date).AddDays(-7)} -MaxEvents 500 -ErrorAction Stop);$eh.available=$true;$eh.critical=@($ev|Where-Object{$_.Level -eq 1}).Count;$eh.error=@($ev|Where-Object{$_.Level -eq 2}).Count;$eh.latest=@($ev|Select-Object -First 10|ForEach-Object{$msg=([string]$_.Message -replace '[\r\n]+',' ');if($msg.Length -gt 240){$msg=$msg.Substring(0,240)};[pscustomobject]@{timeUtc=$_.TimeCreated.ToUniversalTime().ToString('o');provider=$_.ProviderName;eventId=$_.Id;level=[int]$_.Level;message=$msg}})}catch{}",

  "$b=$null; $bt=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if($bt){$charge=$null; if($bt.EstimatedChargeRemaining -ne $null){$charge=[int]$bt.EstimatedChargeRemaining}; $b=[pscustomobject]@{name=$bt.Name;chargePercent=$charge;status=[int]$bt.BatteryStatus}}",
  "[ordered]@{computer=$env:COMPUTERNAME;os=$o.Caption;version=$o.Version;cpu=$c.Name;logicalCores=$c.NumberOfLogicalProcessors;memoryBytes=[int64]$m.TotalPhysicalMemory;freeMemoryBytes=[int64]($o.FreePhysicalMemory*1KB);lastBoot=$o.LastBootUpTime.ToUniversalTime().ToString('o');volumes=$v;physicalDisks=$d;storageDevices=$s;gpus=$g;gpuTelemetry=$gt;eventHealth=$eh;battery=$b} | ConvertTo-Json -Compress -Depth 4"
].join("; ");
const ENCODED_SCRIPT = Buffer.from(REMOTE_SCRIPT, "utf16le").toString("base64");
function defaultDataDir() { return process.env.TRUST5_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5"); }
function validateAlias(alias) { if (typeof alias !== "string" || !ALIAS_RE.test(alias)) { const e = new Error("SSH host must be a configured alias using letters, numbers, dots, underscores or hyphens."); e.code = "VALIDATION_ERROR"; throw e; } return alias; }
function runSsh(alias, timeout = 18000) {
  validateAlias(alias);
  return new Promise((resolve, reject) => {
    const args = ["-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ConnectTimeout=6","-o","ServerAliveInterval=5",alias,"powershell.exe","-NoProfile","-NonInteractive","-EncodedCommand",ENCODED_SCRIPT];
    execFile("ssh.exe", args, { timeout, windowsHide:true, maxBuffer:65536, encoding:"utf8" }, (error, stdout, stderr) => {
      if(error) return reject(new Error("SSH scan failed for " + alias + ": " + String(stderr || error.message).slice(0,500)));
      try { const report=JSON.parse(String(stdout).trim()); resolve({ alias, ...report, scannedAt:new Date().toISOString(), status:"online" }); }
      catch(_) { reject(new Error("SSH host " + alias + " returned an invalid scan report.")); }
    });
  });
}
function createNetworkScanner(options = {}) {
  const dataDir = options.dataDir || defaultDataDir();
  const execute = options.runCommand || runSsh;
  const file = () => path.join(dataDir, "paired-ssh-hosts.json");
  async function read() { try { const x=JSON.parse(await fs.readFile(file(),"utf8")); return Array.isArray(x)?x.filter(a=>typeof a==="string"&&ALIAS_RE.test(a)).slice(0,MAX_HOSTS):[]; } catch(e) { if(e.code==="ENOENT") return []; throw new Error("Paired SSH host list is unreadable; it was not overwritten."); } }
  async function write(hosts) { await fs.mkdir(dataDir,{recursive:true}); const tmp=file()+".tmp"; await fs.writeFile(tmp,JSON.stringify(hosts.slice(0,MAX_HOSTS),null,2),{mode:0o600}); await fs.rename(tmp,file()); }
  return {
    list: async () => read(),
    pair: async (value) => { const alias=validateAlias(value); const hosts=await read(); if(hosts.includes(alias)) return {alias,alreadyPaired:true}; if(hosts.length>=MAX_HOSTS) throw new Error("Maximum of "+MAX_HOSTS+" paired SSH hosts reached."); const report=await execute(alias); await write([...hosts,alias]); return {alias,alreadyPaired:false,report}; },
    unpair: async (value) => { const alias=validateAlias(value), hosts=await read(), next=hosts.filter(x=>x!==alias); await write(next); return {alias,removed:next.length!==hosts.length}; },
    scan: async () => { const hosts=await read(); return Promise.all(hosts.map(async alias=>{try{return await execute(alias);}catch(error){return {alias,status:"offline",error:error.message};}})); }
  };
}
module.exports={ALIAS_RE,validateAlias,createNetworkScanner,runSsh,REMOTE_SCRIPT};
