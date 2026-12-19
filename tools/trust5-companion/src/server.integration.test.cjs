const test=require("node:test"),assert=require("node:assert/strict"); const {createServer,loadCompanionConfig}=require("./server"); const TOKEN="a".repeat(64);
async function start(t,extra={}){const server=createServer({token:TOKEN,extensionId:"abcdefghijklmnopabcdefghijklmnop",store:{listTasks:async()=>[],addTask:async x=>x,changeTask:async()=>null,stopAll:async()=>0},...extra});await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>server.close(r)));return "http://127.0.0.1:"+server.address().port;}
test("system scan requires token and returns real local CPU and memory inventory",async t=>{const b=await start(t);assert.equal((await fetch(b+"/v1/system/scan")).status,401);const r=await fetch(b+"/v1/system/scan",{headers:{Authorization:"Bearer "+TOKEN}});assert.equal(r.status,200);const x=(await r.json()).report;assert.ok(x.cpu.logicalCores>0);assert.ok(x.memory.totalBytes>0);assert.ok(x.storage&&Array.isArray(x.storage.volumes));assert.ok(Array.isArray(x.storage.physicalDisks));});
test("update check requires token and returns channel/version metadata",async t=>{const b=await start(t,{updateManager:{checkForUpdate:async()=>({currentVersion:"0.1.0",channel:"stable",updateAvailable:true,update:{version:"0.2.0"}})}});assert.equal((await fetch(b+"/v1/updates/check")).status,401);const r=await fetch(b+"/v1/updates/check",{headers:{Authorization:"Bearer "+TOKEN}});assert.equal(r.status,200);assert.equal((await r.json()).updateAvailable,true);});
test("health advertises implemented local scan and updater endpoints",async t=>{const b=await start(t);const h=await(await fetch(b+"/v1/health")).json();assert.ok(h.capabilities.includes("system-scan"));assert.ok(h.capabilities.includes("self-update"));});

const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
test("loads Companion token and Chrome extension ID from the installer config file",async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"trust5-config-"));
 const configPath=path.join(dir,"companion-config.json");
 await fs.writeFile(configPath,JSON.stringify({token:TOKEN,extensionId:"abcdefghijklmnopabcdefghijklmnop"}));
 const config=loadCompanionConfig(configPath);
 assert.equal(config.token,TOKEN);
 const secureConfigPath=require("./dpapiConfig").encryptedPath(configPath);
 if(process.platform==="win32"){
  assert.ok(await fs.stat(secureConfigPath));
  assert.equal(await fs.access(configPath).then(()=>true,()=>false),false);
  assert.equal((await fs.readFile(secureConfigPath,"utf8")).includes(TOKEN),false);
 } else {
  assert.equal(await fs.access(configPath).then(()=>true,()=>false),true);
 }
 assert.equal(config.extensionId,"abcdefghijklmnopabcdefghijklmnop");
 const server=createServer({config,store:{listTasks:async()=>[],addTask:async x=>x,changeTask:async()=>null,stopAll:async()=>0}});
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(dir,{recursive:true,force:true});});
 const base="http://127.0.0.1:"+server.address().port;
 const origin="chrome-extension://abcdefghijklmnopabcdefghijklmnop";
 const preflight=await fetch(base+"/v1/tasks",{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Method":"GET","Access-Control-Request-Headers":"authorization"}});
 assert.equal(preflight.status,204);
 assert.equal(preflight.headers.get("access-control-allow-origin"),origin);
 const response=await fetch(base+"/v1/tasks",{headers:{Origin:origin,Authorization:"Bearer "+TOKEN}});
 assert.equal(response.status,200);
});
