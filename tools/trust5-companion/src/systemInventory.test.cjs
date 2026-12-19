const test=require("node:test");
const assert=require("node:assert/strict");
const {scanStorage,readGpuTelemetry,WINDOWS_STORAGE_SCRIPT}=require("./systemInventory");

test("storage scan returns a bounded read-only inventory shape",async()=>{
 const result=await scanStorage();
 assert.equal(typeof result.available,"boolean");
 assert.ok(Array.isArray(result.volumes));
 assert.ok(Array.isArray(result.physicalDisks));
 assert.ok(Array.isArray(result.storageDevices));
 assert.ok(Array.isArray(result.gpus));
 assert.ok(result.battery===null||typeof result.battery==="object");
 assert.ok(result.eventHealth===null||typeof result.eventHealth==="object");
 assert.ok(Array.isArray(result.gpuTelemetry));
});
test("Windows inventory uses fixed read-only CIM, reliability and event queries",()=>{
 for(const query of ["Win32_LogicalDisk","Win32_DiskDrive","Win32_Battery","Get-PhysicalDisk","Get-StorageReliabilityCounter","Win32_VideoController","Get-WinEvent","ReadErrorsTotal","WriteErrorsTotal","PowerOnHours","TemperatureMax"]){
  assert.ok(WINDOWS_STORAGE_SCRIPT.includes(query), "missing fixed inventory query: "+query);
 }
 assert.doesNotMatch(WINDOWS_STORAGE_SCRIPT,/Invoke-Expression|Start-Process|Set-Item|Remove-Item/);
});
test("GPU telemetry is optional and always returns a bounded array",async()=>{
 const result=await readGpuTelemetry();
 assert.ok(Array.isArray(result));
 assert.ok(result.length<=8);
 for(const gpu of result){
  assert.equal(typeof gpu.name,"string");
  assert.ok(gpu.temperatureC===null||typeof gpu.temperatureC==="number");
 }
});
