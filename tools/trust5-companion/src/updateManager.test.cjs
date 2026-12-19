const test=require("node:test"); const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {validateManifest,validateSignedManifest,compareVersions,releaseManifest,signedReleaseManifest,checkForUpdate,startInstaller}=require("./updateManager");
const {signManifest,verifySignedEnvelope}=require("./releaseSignature");
const keys=crypto.generateKeyPairSync("ed25519");
const privatePem=keys.privateKey.export({type:"pkcs8",format:"pem"}).toString();
const publicPem=keys.publicKey.export({type:"spki",format:"pem"}).toString();

test("accepts valid stable HTTPS manifest and normalizes checksum",()=>{const x=validateManifest({channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"A".repeat(64)});assert.equal(x.sha256,"a".repeat(64));});
test("rejects insecure URL, invalid hash, wrong channel and malformed version",()=>{const b={channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"a".repeat(64)};for(const p of [{packageUrl:"http://example.com/a.zip"},{sha256:"bad"},{channel:"beta"},{version:"latest"}])assert.throws(()=>validateManifest({...b,...p}));});
test("compares numeric versions correctly",()=>{assert.ok(compareVersions("1.10.0","1.9.9")>0);assert.equal(compareVersions("1.2.0","1.2.0"),0);});

test("selects the latest stable and beta GitHub release with a checksum-bound asset",()=>{
 const mk=(tag,pre)=>({tag_name:tag,prerelease:pre,draft:false,body:"Notes",published_at:"2026-12-19T00:00:00Z",assets:[{name:"Trust5-Release-"+tag+"-"+"a".repeat(64)+".zip",browser_download_url:"https://github.com/aiagent1510/Trust5-AI/releases/download/"+tag+"/package.zip"}]});
 const releases=[mk("v1.2.0-beta.2",true),mk("v1.1.0",false),mk("v1.2.0-beta.1",true)];
 assert.equal(releaseManifest(releases,"stable").version,"1.1.0");
 assert.equal(releaseManifest(releases,"beta").version,"1.2.0-beta.2");
 assert.equal(releaseManifest(releases,"beta").sha256,"a".repeat(64));
});
test("stable semver is newer than its prerelease and prerelease identifiers compare numerically",()=>{
 assert.ok(compareVersions("1.2.0","1.2.0-beta.9")>0);
 assert.ok(compareVersions("1.2.0-beta.10","1.2.0-beta.2")>0);
});

test("signs and verifies a release manifest and rejects tampering",()=>{
 const manifest={channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"a".repeat(64),notes:"Notes",publishedAt:"2026-12-19T00:00:00Z"};
 const envelope=signManifest(manifest,privatePem);
 assert.equal(validateSignedManifest(envelope,"stable",publicPem).version,"1.2.3");
 const tampered=JSON.parse(JSON.stringify(envelope)); tampered.manifest.sha256="b".repeat(64);
 assert.throws(()=>verifySignedEnvelope(tampered,publicPem),/signature verification failed/);
 assert.throws(()=>verifySignedEnvelope({schema:"wrong",manifest,signature:envelope.signature},publicPem),/unexpected format/);
});

test("selects the latest signed release manifest and binds it to its package asset",async()=>{
 const sha="a".repeat(64), tag="v1.2.0";
 const manifest={channel:"stable",version:"1.2.0",packageUrl:"https://github.com/aiagent1510/Trust5-AI/releases/download/"+tag+"/Trust5-Release-"+tag+"-"+sha+".zip",sha256:sha,notes:"Signed",publishedAt:"2026-12-19T00:00:00Z"};
 const envelope=signManifest(manifest,privatePem);
 const releases=[{tag_name:tag,prerelease:false,draft:false,body:"Notes",assets:[{name:"Trust5-Update-"+tag+".json",browser_download_url:"https://github.com/aiagent1510/Trust5-AI/releases/download/"+tag+"/Trust5-Update-"+tag+".json"},{name:"Trust5-Release-"+tag+"-"+sha+".zip",browser_download_url:manifest.packageUrl}]}];
 const seen=[]; const update=await signedReleaseManifest(releases,"stable",publicPem,async url=>{seen.push(url);return envelope;});
 assert.equal(update.version,"1.2.0");
 assert.equal(seen.length,1);
 const badReleases=JSON.parse(JSON.stringify(releases)); badReleases[0].assets[1].browser_download_url=manifest.packageUrl.replace(".zip","-other.zip");
 await assert.rejects(()=>signedReleaseManifest(badReleases,"stable",publicPem,async()=>envelope),/does not match a release asset/);
});

test("checkForUpdate requires a signed manifest for custom feeds",async()=>{
 const manifest={channel:"beta",version:"1.3.0-beta.1",packageUrl:"https://example.com/beta.zip",sha256:"c".repeat(64),notes:"",publishedAt:null};
 const envelope=signManifest(manifest,privatePem);
 const unsigned={...manifest};
 await assert.rejects(()=>checkForUpdate({currentVersion:"1.2.0",channel:"beta",publicKey:publicPem,feedUrl:"https://example.com/feed.json",request:async()=>unsigned}),/unexpected format/);
 const result=await checkForUpdate({currentVersion:"1.2.0",channel:"beta",publicKey:publicPem,feedUrl:"https://example.com/feed.json",request:async()=>envelope});
 assert.equal(result.updateAvailable,true);
 assert.equal(result.update.version,"1.3.0-beta.1");
});

test("startInstaller passes version and checksum to the Windows updater",()=>{
 let captured=null;
 const spawnImpl=(command,args,options)=>{captured={command,args,options};return{pid:4321,unref(){}};};
 const original=process.platform; Object.defineProperty(process,"platform",{value:"win32",configurable:true});
 try{
  const fakeScript="C:\\Trust5\\Update-Trust5.ps1"; const fs=require("node:fs");
  const exists=fs.existsSync; fs.existsSync=(p)=>p===fakeScript;
  try{
   const result=startInstaller({version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"a".repeat(64)},"C:\\Trust5\\install",fakeScript,{spawnImpl});
   assert.equal(result.pid,4321);
   assert.equal(captured.command,"powershell.exe");
   assert.ok(captured.args.includes("-ExpectedVersion"));
   assert.equal(captured.args[captured.args.indexOf("-ExpectedVersion")+1],"1.2.3");
   assert.equal(captured.args[captured.args.indexOf("-ExpectedSha256")+1],"a".repeat(64));
   assert.equal(captured.options.detached,true);
  } finally { fs.existsSync=exists; }
 } finally { Object.defineProperty(process,"platform",{value:original,configurable:true}); }
});
