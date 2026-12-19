const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {verifyPackageSignature}=require("./verifyPackageSignature");

test("accepts a known Trust5 Ed25519 package signature and rejects tampering",t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"trust5-signature-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,"package.zip");
 const signature=path.join(dir,"package.zip.sig");
 fs.writeFileSync(file,"Trust5 Ed25519 signature verifier fixture v1\n");
 fs.writeFileSync(signature,"8dUrEeWTxjjKdE+8pvWAHiiQZyptzMO85Aq1uPd4LIlX0BQ3GVp0WEWhaGdnIcxVJQW5R4Dsck0H2h192hHXAQ==");
 assert.equal(verifyPackageSignature(file,signature),true);
 fs.writeFileSync(file,"tampered Trust5 package");
 assert.throws(()=>verifyPackageSignature(file,signature),/publisher signature verification failed/);
});
