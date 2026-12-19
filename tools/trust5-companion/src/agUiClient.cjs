"use strict";
const {normalizeEndpoint}=require("./agentAdapters.cjs");
function parseSseBlock(block){
 let eventName="";const data=[];
 for(const line of block.split(/\r?\n/)){if(!line||line.startsWith(":"))continue;if(line.startsWith("event:"))eventName=line.slice(6).trim();else if(line.startsWith("data:"))data.push(line.slice(5).replace(/^ /,""));}
 if(!data.length)return null;const raw=data.join("\n").trim();if(raw==="[DONE]")return {type:"RUN_FINISHED"};
 let event;try{event=JSON.parse(raw);}catch(_){const e=new Error("Agent returned malformed AG-UI event JSON.");e.code="AG_UI_PROTOCOL_ERROR";throw e;}
 if(!event||typeof event!=="object"||Array.isArray(event)) {const e=new Error("Agent returned an invalid AG-UI event.");e.code="AG_UI_PROTOCOL_ERROR";throw e;}
 if(!event.type&&eventName)event.type=eventName;if(typeof event.type!=="string"){const e=new Error("AG-UI event is missing its type.");e.code="AG_UI_PROTOCOL_ERROR";throw e;}return event;
}
async function runAgUiAgent(options={}){
 const endpoint=normalizeEndpoint(options.endpoint);const input=options.input;
 if(!input||typeof input!=="object"||Array.isArray(input)||typeof input.threadId!=="string"||!input.threadId.trim()||typeof input.runId!=="string"||!input.runId.trim()||!Array.isArray(input.messages)){const e=new Error("AG-UI input requires threadId, runId and a messages array.");e.code="VALIDATION_ERROR";throw e;}
 if(input.messages.length>1000){const e=new Error("AG-UI message history exceeds the 1,000 message limit.");e.code="VALIDATION_ERROR";throw e;}
 const payload={...input,protocolVersion:input.protocolVersion||"1.0"};const serialized=JSON.stringify(payload);if(Buffer.byteLength(serialized,"utf8")>1024*1024){const e=new Error("AG-UI request exceeds the 1 MB limit.");e.code="VALIDATION_ERROR";throw e;}
 const fetchImpl=options.fetchImpl||globalThis.fetch;if(typeof fetchImpl!=="function")throw new Error("This Companion runtime does not provide fetch.");
 const headers={"Content-Type":"application/json","Accept":"text/event-stream, application/json"};if(options.token)headers.Authorization="Bearer "+options.token;
 const response=await fetchImpl(endpoint,{method:"POST",headers,body:serialized,signal:options.signal,redirect:"error"});
 if(!response.ok){const e=new Error("Agent endpoint returned HTTP "+response.status+".");e.code="AGENT_HTTP_ERROR";e.status=response.status;throw e;}
 const events=[];const maxEvents=Number.isInteger(options.maxEvents)?Math.max(1,Math.min(5000,options.maxEvents)):2000;
 const emit=(event)=>{if(!event)return;if(events.length>=maxEvents){const e=new Error("Agent exceeded the event limit for one run.");e.code="AG_UI_EVENT_LIMIT";throw e;}events.push(event);if(typeof options.onEvent==="function")options.onEvent(event);};
 const type=(response.headers.get("content-type")||"").toLowerCase();
 if(type.includes("text/event-stream")){
  if(!response.body?.getReader){const text=await response.text();for(const block of text.split(/\r?\n\r?\n/))emit(parseSseBlock(block));}
  else{const reader=response.body.getReader();const decoder=new TextDecoder();let buffer="";while(true){const part=await reader.read();buffer+=decoder.decode(part.value||new Uint8Array(),{stream:!part.done});let boundary;while((boundary=buffer.search(/\r?\n\r?\n/))>=0){const block=buffer.slice(0,boundary);const delimiter=buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];buffer=buffer.slice(boundary+delimiter.length);emit(parseSseBlock(block));}if(part.done)break;}if(buffer.trim())emit(parseSseBlock(buffer));}
 }else if(type.includes("application/json")){const data=await response.json();if(Array.isArray(data.events))data.events.forEach(emit);else if(data&&typeof data.type==="string")emit(data);else if(data&&Array.isArray(data.data))data.data.forEach(emit);else{const e=new Error("Agent JSON response did not contain AG-UI events.");e.code="AG_UI_PROTOCOL_ERROR";throw e;}}
 else{const e=new Error("Agent response must be AG-UI server-sent events or JSON.");e.code="AG_UI_PROTOCOL_ERROR";throw e;}
 return {threadId:payload.threadId,runId:payload.runId,eventCount:events.length,events,finished:events.some(event=>event.type==="RUN_FINISHED"),failed:events.some(event=>event.type==="RUN_ERROR")};
}
module.exports={parseSseBlock,runAgUiAgent};
