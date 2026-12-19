"use strict";
const ADAPTERS=Object.freeze([
{id:"trust5-native",name:"Trust5 Native",protocol:"native",role:"orchestrator",capabilities:["model-routing","browser","computer","files","memory","mcp","network-scan","repair"]},
{id:"hermes",name:"Hermes Agent",protocol:"cli-or-http",role:"specialist",capabilities:["persistent-memory","skill-learning","session-search","delegation","terminal","browser","scheduled-jobs"],repository:"https://github.com/NousResearch/hermes-agent",license:"MIT"},
{id:"openbot-agui",name:"OpenBot / AG-UI",protocol:"ag-ui",role:"workspace",capabilities:["persistent-coworkers","computer-sandbox","browser","shell","files","approvals","routines","agent-interoperability"],repository:"https://github.com/CopilotKit/OpenBot",license:"MIT"},
{id:"skyvern",name:"Skyvern",protocol:"rest-or-sdk",role:"browser-specialist",capabilities:["visual-browser","playwright","workflow-chaining","structured-extraction","authentication"],repository:"https://github.com/Skyvern-AI/skyvern",license:"AGPL-3.0",isolation:"separate-process"},
{id:"openhands",name:"OpenHands",protocol:"http-or-acp",role:"coding-specialist",capabilities:["software-engineering","sandboxed-execution","multi-backend","automation"],repository:"https://github.com/OpenHands/OpenHands",license:"MIT"},
{id:"openjarvis",name:"OpenJarvis",protocol:"openai-compatible-http",role:"local-first-orchestrator",capabilities:["local-first-model-routing","hardware-aware-inference","agent-types","persistent-memory","mcp","trace-learning","quality-and-efficiency-evaluation","scheduled-monitoring"],repository:"https://github.com/open-jarvis/OpenJarvis",license:"Apache-2.0",runtime:"separate-python-service"},
{id:"open-interpreter",name:"Open Interpreter",protocol:"cli-or-http",role:"computer-specialist",capabilities:["local-code-execution","computer-control","data-analysis"],repository:"https://github.com/OpenInterpreter/openinterpreter",license:"Apache-2.0"}
]);
const BY_ID=new Map(ADAPTERS.map(a=>[a.id,a]));
function listAdapters(){return ADAPTERS.map(a=>({...a,capabilities:[...a.capabilities]}));}
function normalizeEndpoint(value){
 let url;try{url=new URL(String(value||""));}catch(_){const e=new Error("Agent endpoint must be a valid URL.");e.code="VALIDATION_ERROR";throw e;}
 if(url.username||url.password||url.search||url.hash||!["http:","https:"].includes(url.protocol)){const e=new Error("Agent endpoint must use HTTP or HTTPS and must not contain credentials, query strings or fragments.");e.code="VALIDATION_ERROR";throw e;}
 const local=new Set(["localhost","127.0.0.1","[::1]"]);if(url.protocol==="http:"&&!local.has(url.hostname)){const e=new Error("Remote agent endpoints must use HTTPS. Plain HTTP is allowed only for loopback services.");e.code="VALIDATION_ERROR";throw e;}
 return url.toString().replace(/\/$/,"");
}
function validateConnection(input){
 const adapter=BY_ID.get(String(input?.adapter||""));if(!adapter){const e=new Error("Unknown Trust5 agent adapter.");e.code="VALIDATION_ERROR";throw e;}
 const endpoint=normalizeEndpoint(input.endpoint);const name=String(input.name||adapter.name).trim();if(!name||name.length>80){const e=new Error("Agent connection name must be between 1 and 80 characters.");e.code="VALIDATION_ERROR";throw e;}
 const secretName=input.secretName==null?null:String(input.secretName);if(secretName&&!/^agent_[A-Za-z0-9_-]{1,48}$/.test(secretName)){const e=new Error("Agent credentials must use a namespaced Trust5 vault secret name.");e.code="VALIDATION_ERROR";throw e;}
 return {id:adapter.id,name,protocol:adapter.protocol,endpoint,secretName,capabilities:[...adapter.capabilities]};
}
module.exports={ADAPTERS,listAdapters,normalizeEndpoint,validateConnection};
