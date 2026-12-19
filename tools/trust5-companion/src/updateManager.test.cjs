const test=require("node:test"); const assert=require("node:assert/strict");
const {validateManifest,compareVersions,releaseManifest}=require("./updateManager");
test("accepts valid stable HTTPS manifest and normalizes checksum",()=>{const x=validateManifest({channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",signatureUrl:"https://example.com/a.zip.sig",sha256:"A".repeat(64)});assert.equal(x.sha256,"a".repeat(64));});
test("rejects insecure URL, invalid hash, wrong channel and malformed version",()=>{const b={channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",signatureUrl:"https://example.com/a.zip.sig",sha256:"a".repeat(64)};for(const p of [{packageUrl:"http://example.com/a.zip"},{signatureUrl:"http://example.com/a.zip.sig"},{sha256:"bad"},{channel:"beta"},{version:"latest"}])assert.throws(()=>validateManifest({...b,...p}));});
test("compares numeric versions correctly",()=>{assert.ok(compareVersions("1.10.0","1.9.9")>0);assert.equal(compareVersions("1.2.0","1.2.0"),0);});

test("selects the latest stable and beta GitHub release with a checksum-bound asset",()=>{
 const mk=(tag,pre)=>{const name="Trust5-Release-"+tag+"-"+"a".repeat(64)+".zip";return {tag_name:tag,prerelease:pre,draft:false,body:"Notes",published_at:"2026-12-19T00:00:00Z",assets:[{name,browser_download_url:"https://github.com/aiagent1510/Trust5-AI/releases/download/"+tag+"/"+name},{name:name+".sig",browser_download_url:"https://github.com/aiagent1510/Trust5-AI/releases/download/"+tag+"/"+name+".sig"}]};};
 const releases=[mk("v1.2.0-beta.2",true),mk("v1.1.0",false),mk("v1.2.0-beta.1",true)];
 assert.equal(releaseManifest(releases,"stable").version,"1.1.0");
 assert.equal(releaseManifest(releases,"beta").version,"1.2.0-beta.2");
 assert.equal(releaseManifest(releases,"beta").sha256,"a".repeat(64));
 const unsigned=mk("v1.3.0",false); unsigned.assets.pop(); assert.throws(()=>releaseManifest([unsigned],"stable"));
});
test("stable semver is newer than its prerelease and prerelease identifiers compare numerically",()=>{
 assert.ok(compareVersions("1.2.0","1.2.0-beta.9")>0);
 assert.ok(compareVersions("1.2.0-beta.10","1.2.0-beta.2")>0);
});
