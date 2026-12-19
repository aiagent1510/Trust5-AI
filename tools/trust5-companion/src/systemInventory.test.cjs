const test=require("node:test");
const assert=require("node:assert/strict");
const {scanStorage,WINDOWS_STORAGE_SCRIPT}=require("./systemInventory");

test("storage scan returns a bounded read-only inventory shape",async()=>{
 const result=await scanStorage();
 assert.equal(typeof result.available,"boolean");
 assert.ok(Array.isArray(result.volumes));
 assert.ok(Array.isArray(result.physicalDisks));
 assert.ok(Array.isArray(result.storageDevices));
 assert.ok(Array.isArray(result.gpus));
 assert.ok(result.battery===null||typeof result.battery==="object");
});
test("Windows inventory uses fixed read-only CIM and storage queries",()=>{
 for(const query of ["Win32_LogicalDisk","Win32_DiskDrive","Win32_Battery","Get-PhysicalDisk","Get-StorageReliabilityCounter","Win32_VideoController"]){
  assert.ok(WINDOWS_STORAGE_SCRIPT.includes(query), "missing fixed inventory query: "+query);
 }
 assert.doesNotMatch(WINDOWS_STORAGE_SCRIPT,/Invoke-Expression|Start-Process|Set-Item|Remove-Item/);
});
