const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const DEFAULT_FEED = "https://api.github.com/repos/aiagent1510/Trust5-AI/releases?per_page=30";
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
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
      res.on("data", chunk => { size += chunk.length; if (size > 524288) req.destroy(new Error("Update feed is too large.")); else chunks.push(chunk); });
      res.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (_) { reject(new Error("Update feed contains invalid JSON.")); } });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Update feed request timed out.")));
    req.on("error", reject);
  });
}
function validateManifest(m, channel="stable") {
  if (!m || m.channel !== channel || !VERSION_RE.test(m.version || "") || typeof m.packageUrl !== "string" || typeof m.signatureUrl !== "string" || !/^[a-f0-9]{64}$/i.test(m.sha256 || "")) throw new Error("Update manifest is invalid.");
  const u = new URL(m.packageUrl);
  const signature = new URL(m.signatureUrl);
  if (u.protocol !== "https:" || u.username || u.password || signature.protocol !== "https:" || signature.username || signature.password) throw new Error("Update package and signature must use credential-free HTTPS.");
  return { channel, version:m.version, packageUrl:u.toString(), signatureUrl:signature.toString(), sha256:m.sha256.toLowerCase(), notes:String(m.notes || "").slice(0,4000), publishedAt:m.publishedAt || null };
}
function compareVersions(a,b) {
  const parse=v=>{const m=String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);return m?{n:m.slice(1,4).map(Number),pre:m[4]?m[4].split("."):null}:null;};
  const x=parse(a),y=parse(b); if(!x||!y) return 0;
  for(let i=0;i<3;i++) if(x.n[i]!==y.n[i]) return x.n[i]-y.n[i];
  if(!x.pre&&!y.pre)return 0; if(!x.pre)return 1; if(!y.pre)return -1;
  for(let i=0;i<Math.max(x.pre.length,y.pre.length);i++){if(x.pre[i]===undefined)return -1;if(y.pre[i]===undefined)return 1;if(x.pre[i]===y.pre[i])continue;const xn=/^\d+$/.test(x.pre[i]),yn=/^\d+$/.test(y.pre[i]);if(xn&&yn)return Number(x.pre[i])-Number(y.pre[i]);if(xn!==yn)return xn?-1:1;return x.pre[i].localeCompare(y.pre[i]);} return 0;
}
function releaseManifest(releases,channel) {
  if(!Array.isArray(releases)) throw new Error("GitHub release feed returned an unexpected response.");
  const candidates=releases.filter(r=>r&&!r.draft&&(channel==="beta"||!r.prerelease)).map(r=>{
    const tag=String(r.tag_name||"").replace(/^v/,"");
    const asset=(r.assets||[]).find(a=>{const m=String(a.name||"").match(/^Trust5-Release-v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-([a-f0-9]{64})\.zip$/i);return m&&m[1]===tag;});
    if(!asset||!asset.browser_download_url)return null;
    const signatureAsset=(r.assets||[]).find(a=>a.name===asset.name+".sig"&&a.browser_download_url);
    if(!signatureAsset)return null;
    const match=String(asset.name).match(/^Trust5-Release-v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-([a-f0-9]{64})\.zip$/i);
    return {channel,version:tag,packageUrl:asset.browser_download_url,signatureUrl:signatureAsset.browser_download_url,sha256:match[2],notes:String(r.body||"").slice(0,4000),publishedAt:r.published_at||null};
  }).filter(Boolean).sort((a,b)=>compareVersions(b.version,a.version));
  if(!candidates.length) throw new Error("No published Trust5 "+channel+" release with a verified SHA-256 asset was found.");
  return validateManifest(candidates[0],channel);
}
async function checkForUpdate({currentVersion="0.1.0",channel="stable"}={}) {
  const customFeed=channel==="beta"?(process.env.TRUST5_UPDATE_FEED_URL_BETA||""):(process.env.TRUST5_UPDATE_FEED_URL||"");
  const feedData=await requestJson(customFeed||DEFAULT_FEED);
  const update=customFeed?validateManifest(feedData,channel):releaseManifest(feedData,channel);
  return {currentVersion,channel,updateAvailable:compareVersions(update.version,currentVersion)>0,update};
}
function startInstaller(update,installRoot,scriptPath) {
  if(process.platform!=="win32") throw new Error("Automatic installation is supported on Windows only.");
  if(!path.isAbsolute(installRoot) || !fs.existsSync(scriptPath)) throw new Error("Updater configuration is incomplete.");
  const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",scriptPath,"-PackageUrl",update.packageUrl,"-SignatureUrl",update.signatureUrl,"-ExpectedSha256",update.sha256,"-InstallRoot",installRoot],{detached:true,stdio:"ignore",windowsHide:true});
  child.unref(); return {accepted:true,pid:child.pid||null};
}
module.exports={DEFAULT_FEED,validateManifest,compareVersions,releaseManifest,checkForUpdate,startInstaller};