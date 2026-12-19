"use strict";
const fs=require("node:fs");const path=require("node:path");const os=require("node:os");
function redact(value,key=""){
 if(/secret|token|password|api.?key|credential/i.test(key))return "[REDACTED]";
 if(Array.isArray(value))return value.map(item=>redact(item));
 if(value&&typeof value==="object"){const out={};for(const [k,v] of Object.entries(value))out[k]=redact(v,k);return out;}
 if(typeof value==="string"&&value.length>1200)return value.slice(0,1200)+"…";
 return value;
}
function createRecoveryJournal(options={}){
 const file=options.filePath||path.join(process.env.LOCALAPPDATA||os.homedir(),"Trust5","recovery-journal.json");
 const maxEntries=Number.isInteger(options.maxEntries)?Math.max(10,Math.min(2000,options.maxEntries)):500;
 function append(event){
  const entry={recordedAt:new Date().toISOString(),...redact(event||{})};
  fs.mkdirSync(path.dirname(file),{recursive:true});
  let entries=[];try{entries=fs.readFileSync(file,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));}catch(error){if(error.code!=="ENOENT")throw error;}
  entries.push(entry);entries=entries.slice(-maxEntries);
  const temp=file+"."+process.pid+".tmp";
  try{fs.writeFileSync(temp,entries.map(item=>JSON.stringify(item)).join(os.EOL)+os.EOL,{mode:0o600});fs.renameSync(temp,file);}catch(error){try{fs.rmSync(temp,{force:true});}catch(_){}throw error;}
  return entry;
 }
 function list(){try{return fs.readFileSync(file,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));}catch(error){if(error.code==="ENOENT")return [];throw error;}}
 return {append,list};
}
module.exports={redact,createRecoveryJournal};
