const test=require("node:test"); const assert=require("node:assert/strict");
const {validateManifest,compareVersions}=require("./updateManager");
test("accepts valid stable HTTPS manifest and normalizes checksum",()=>{const x=validateManifest({channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"A".repeat(64)});assert.equal(x.sha256,"a".repeat(64));});
test("rejects insecure URL, invalid hash, wrong channel and malformed version",()=>{const b={channel:"stable",version:"1.2.3",packageUrl:"https://example.com/a.zip",sha256:"a".repeat(64)};for(const p of [{packageUrl:"http://example.com/a.zip"},{sha256:"bad"},{channel:"beta"},{version:"latest"}])assert.throws(()=>validateManifest({...b,...p}));});
test("compares numeric versions correctly",()=>{assert.ok(compareVersions("1.10.0","1.9.9")>0);assert.equal(compareVersions("1.2.0","1.2.0"),0);});
