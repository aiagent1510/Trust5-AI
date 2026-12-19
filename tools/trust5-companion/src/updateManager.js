const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const DEFAULT_FEED = "https://trustfive.co.uk/updates/stable.json";
const VERSION_RE = /^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/;
function requestJson(url, timeoutMs = 10000, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed; try { parsed = new URL(url); } catch (_) { return reject(new Error("Invalid update feed URL.")); }
    if (parsed.protocol !== "https:") return reject(new Error("Update feed must use HTTPS."));
    const req = https.get(parsed, { headers: { accept: "application/json", "user-agent": "Trust5-Updater" } }, (res) => {
      if ([301,302,303,307,308].includes(res.statusCode)) {
        const location = res.headers.location; res.resume();
        if (!location || redirects >= 5) return reject(new Error("Update feed redirect limit exceeded."));
        const next = new URL(location, parsed);
        if (next.protocol !== "https:") return reject(new Error("Update feed redirect must use HTTPS."));
        return resolve(requestJson(next.toString(), timeoutMs, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error("Update feed returned HTTP " + res.statusCode + ".")); }
      const chunks=[]; let size=0;
      res.on("data", chunk => { size += chunk.length; if (size > 131072) req.destroy(new Error("Update feed is too large.")); else chunks.push(chunk); });
      res.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (_) { reject(new Error("Update feed contains invalid JSON.")); } });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Update feed request timed out.")));
    req.on("error", reject);
  });
}
function validateManifest(m, channel="stable") {
  if (!m || m.channel !== channel || !VERSION_RE.test(m.version || "") || typeof m.packageUrl !== "string" || !/^[a-f0-9]{64}$/i.test(m.sha256 || "")) throw new Error("Update manifest is invalid.");
  const u = new URL(m.packageUrl);
  if (u.protocol !== "https:" || u.username || u.password) throw new Error("Update package must use credential-free HTTPS.");
  return { channel, version:m.version, packageUrl:u.toString(), sha256:m.sha256.toLowerCase(), notes:String(m.notes || "").slice(0,4000), publishedAt:m.publishedAt || null };
}
function compareVersions(a,b) { const x=a.split(/[.-]/).slice(0,3).map(Number), y=b.split(/[.-]/).slice(0,3).map(Number); for(let i=0;i<3;i++){if((x[i]||0)!==(y[i]||0)) return (x[i]||0)-(y[i]||0);} return 0; }
async function checkForUpdate({currentVersion="0.1.0",channel="stable"}={}) {
  const feed = channel==="beta" ? (process.env.TRUST5_UPDATE_FEED_URL_BETA || DEFAULT_FEED) : (process.env.TRUST5_UPDATE_FEED_URL || DEFAULT_FEED);
  const update=validateManifest(await requestJson(feed),channel);
  return {currentVersion,channel,updateAvailable:compareVersions(update.version,currentVersion)>0,update};
}
function startInstaller(update,installRoot,scriptPath) {
  if(process.platform!=="win32") throw new Error("Automatic installation is supported on Windows only.");
  if(!path.isAbsolute(installRoot) || !fs.existsSync(scriptPath)) throw new Error("Updater configuration is incomplete.");
  const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",scriptPath,"-PackageUrl",update.packageUrl,"-ExpectedSha256",update.sha256,"-InstallRoot",installRoot],{detached:true,stdio:"ignore",windowsHide:true});
  child.unref(); return {accepted:true,pid:child.pid||null};
}
module.exports={DEFAULT_FEED,validateManifest,compareVersions,checkForUpdate,startInstaller};