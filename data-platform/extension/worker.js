/* 扩展私有后台：先持久化，再发送；网页没有控制入口、凭据或DOM桥。 */
importScripts('config.js');
let chain=Promise.resolve();
const serial=fn=>{const next=chain.then(fn,fn);chain=next.catch(()=>{});return next;};
const key='capture_state_v1';
const load=async()=> (await chrome.storage.local.get(key))[key]??{jobs:[],tabs:{}};
const save=async state=>chrome.storage.local.set({[key]:state});
// 采集队列只允许扩展可信后台访问，内容脚本仅能发送既定采集消息。
void chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
function trustedSender(sender){
  try{return sender.id===chrome.runtime.id&&sender.tab?.id!=null&&sender.frameId===0&&new URL(sender.url).origin===COLLECTOR_ORIGIN;}catch{return false;}
}
async function drain(state){
 while(state.jobs.length){
  const job=state.jobs[0];
  if(!job.expectedSessionId){state.jobs.shift();await save(state);continue;}
  const response=await fetch(COLLECTOR_ORIGIN+job.path,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({...job.body,expectedSessionId:job.expectedSessionId}),signal:AbortSignal.timeout(10000)});
  if(response.status===409){
   const rejection=await response.json().catch(()=>null);
   if(rejection?.code==='collection_paused'||rejection?.code==='collection_session_changed'){
    job.paused=true;state.jobs.shift();await save(state);continue;
   }
  }
  if(!response.ok)throw Error('collector HTTP '+response.status);
  const ack=await response.json();
  if(job.path==='/api/events'){
   const counts=[ack.accepted,ack.duplicateCount,ack.rejectedCount];
   if(ack.committed!==true||!counts.every(n=>Number.isSafeInteger(n)&&n>=0)||counts.reduce((a,b)=>a+b,0)!==job.body.events.length||ack.rejectedCount!==0)throw Error('missing event commit');
   for(const event of job.body.events)if(event.eventType==='document_end'){
    const tab=state.tabs[job.tabId];
    if(tab?.expectedSessionId!==job.expectedSessionId)continue;
    const docs=tab.documents;
    const id=event.payload.documentId;
    state.tabs[job.tabId].documents=[...docs.filter(d=>d.documentId!==id),{documentId:id,finalSequence:event.sequence,eventCount:event.payload.eventCount}];
   }
  }else if(ack.accepted!==true)throw Error('snapshot rejected');
  job.ack=ack;state.jobs.shift();await save(state);
 }
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(!trustedSender(sender)||!['capture_enabled','capture_batch','capture_snapshot','capture_closing'].includes(message?.type))return;
 serial(async()=>{
  if(message.type==='capture_enabled'){
   const response=await fetch(COLLECTOR_ORIGIN+'/api/client-session',{credentials:'include',signal:AbortSignal.timeout(10000)});
   if(!response.ok)throw Error('capture mode handshake failed');
   const binding=await response.json();
   const enabled=binding.captureTransport!=='human_page'&&!binding.paused
    &&Number.isSafeInteger(binding.dataVersion)&&/^[a-f0-9-]{36}$/i.test(binding.sessionId);
   if(enabled){
    const state=await load();
    const tabId=sender.tab.id;
    if(state.tabs[tabId]?.expectedSessionId!==binding.sessionId){
     // 清单随任务切换；待发数据仍绑定原会话。
     state.tabs[tabId]={url:sender.url,documents:[],expectedSessionId:binding.sessionId};
     await save(state);
    }
   }
   return {enabled,sessionId:binding.sessionId,dataVersion:binding.dataVersion};
  }
  if(!/^[a-f0-9-]{36}$/i.test(message.sessionId))return {ok:false,paused:true};
  const state=await load();const tabId=sender.tab.id;
  state.tabs[tabId]??={url:sender.url,documents:[]};state.tabs[tabId].url=sender.url;
  const tab=state.tabs[tabId];
  if(tab.expectedSessionId&&tab.expectedSessionId!==message.sessionId)return {ok:false,paused:true};
  tab.expectedSessionId=message.sessionId;
  // 关闭时应核对所有已观测文档，不能用上一页的结束清单冒充当前页。
  const observedDocumentId=message.body?.pointerSampling?.documentId;
  if(typeof observedDocumentId==='string'){
   state.tabs[tabId].currentDocumentId=observedDocumentId;
   state.tabs[tabId].observedDocumentIds=[...new Set([...(state.tabs[tabId].observedDocumentIds??[]),observedDocumentId])];
  }
  const jobs=[];
  if(message.type==='capture_closing'){
   const all=message.body.events;
   for(let i=0;i<all.length;i+=100){const events=all.slice(i,i+100);jobs.push({id:crypto.randomUUID(),tabId,path:'/api/events',body:{...message.body,batchId:crypto.randomUUID(),events,firstSequence:events[0].sequence,lastSequence:events.at(-1).sequence}});}
  }else jobs.push({id:crypto.randomUUID(),tabId,path:message.type==='capture_batch'?'/api/events':'/api/client-info',body:message.body});
  for(const job of jobs)job.expectedSessionId=state.tabs[tabId].expectedSessionId;
  state.jobs.push(...jobs);await save(state);
  await drain(state);
  if(jobs.some(job=>job.paused))return {ok:false,paused:true};
  const ack=message.type==='capture_snapshot'?jobs[0].ack:{committed:true,accepted:jobs.reduce((n,j)=>n+(j.ack?.accepted??0),0),duplicateCount:jobs.reduce((n,j)=>n+(j.ack?.duplicateCount??0),0),rejectedCount:jobs.reduce((n,j)=>n+(j.ack?.rejectedCount??0),0)};
  return {ok:true,ack};
 }).then(reply,error=>reply({ok:false,error:String(error)}));return true;
});
globalThis.tracecartExtensionStatus=async()=>{const state=await load();const tabs=await Promise.all(Object.entries(state.tabs).map(async([tabId,value])=>{
  let url=value.url;try{url=(await chrome.tabs.get(Number(tabId))).url??url;}catch{}
  return {tabId:Number(tabId),...value,url};
}));return {ready:true,runtimeDataVersion:true,origin:COLLECTOR_ORIGIN,permissions:['storage'],pendingJobs:state.jobs.length,tabs};};
globalThis.tracecartExtensionFinalize=async(tabId)=>{
 const before=await load();if(!before.tabs[tabId]?.expectedSessionId)return {confirmed:false,documents:[],error:'collector session not bound'};
 let current;
 try{current=await chrome.tabs.sendMessage(tabId,{type:'finalize_capture'},{frameId:0});}
 catch(error){return {confirmed:false,documents:[],error:String(error)};}
 return serial(async()=>{
  const state=await load();
  try{await drain(state);}catch(error){return {confirmed:false,documents:state.tabs[tabId]?.documents??[],error:String(error)};}
  return {confirmed:current?.confirmed===true&&!state.jobs.some(job=>job.tabId===tabId),documents:state.tabs[tabId]?.documents??[]};
 });
};
globalThis.tracecartExtensionBind=(tabId,sessionId)=>serial(async()=>{
 if(!Number.isSafeInteger(tabId)||!(/^[a-f0-9-]{36}$/i.test(sessionId)))throw Error('invalid trusted binding');
 const tab=await chrome.tabs.get(tabId);if(new URL(tab.url).origin!==COLLECTOR_ORIGIN)throw Error('binding origin mismatch');
 const state=await load();const item=state.tabs[tabId]??={url:tab.url,documents:[]};
 if(item.expectedSessionId&&item.expectedSessionId!==sessionId)throw Error('profile already belongs to another task; use a fresh profile');
 item.expectedSessionId=sessionId;
 for(const job of state.jobs)if(job.tabId===tabId){if(job.expectedSessionId&&job.expectedSessionId!==sessionId)throw Error('queued session mismatch');job.expectedSessionId=sessionId;}
 await save(state);await drain(state);return {bound:true,tabId,sessionId};
});
chrome.runtime.onStartup.addListener(()=>{void serial(async()=>{const state=await load();await drain(state);}).catch(()=>{});});
