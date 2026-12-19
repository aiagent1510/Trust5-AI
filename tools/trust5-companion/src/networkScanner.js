const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const MAX_HOSTS = 25;
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const REMOTE_SCRIPT = "$c=Get-CimInstance Win32_Processor | Select-Object -First 1; $m=Get-CimInstance Win32_ComputerSystem; $o=Get-CimInstance Win32_OperatingSystem; [ordered]@{computer=$env:COMPUTERNAME;os=$o.Caption;version=$o.Version;cpu=$c.Name;logicalCores=$c.NumberOfLogicalProcessors;memoryBytes=[int64]$m.TotalPhysicalMemory;freeMemoryBytes=[int64]($o.FreePhysicalMemory*1KB);lastBoot=$o.LastBootUpTime.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress";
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
module.exports={ALIAS_RE,validateAlias,createNetworkScanner,runSsh};
