import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';
const here=path.dirname(fileURLToPath(import.meta.url));
const arg=process.argv.indexOf('--origin');
const origin=arg<0?'https://42.193.237.190':process.argv[arg+1];
const parsed=new URL(origin);
if(parsed.origin!==origin || !(origin==='https://42.193.237.190'||(['127.0.0.1','localhost'].includes(parsed.hostname)&&parsed.protocol==='http:'))) throw Error('Only production or explicit loopback test origin is allowed');
const dest=process.env.TRACECART_EXTENSION_DIST?path.resolve(process.env.TRACECART_EXTENSION_DIST):path.join(here,'dist');
await mkdir(dest,{recursive:true});
const versions=await readFile(path.join(here,'../../contracts/data-version.ts'),'utf8').catch(()=>readFile(path.join(here,'../../../contracts/data-version.ts'),'utf8'));
let sdk=await readFile(path.join(here,'../sdk/telemetry.ts'),'utf8');
let fingerprint=await readFile(path.join(here,'../sdk/fingerprint.ts'),'utf8');
const browserPage=await readFile(path.join(here,'../../contracts/browser-page.ts'),'utf8');
const strip=s=>s.replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
sdk=strip(sdk);fingerprint=strip(fingerprint);
sdk=sdk.replace(/declare global \{ interface Window .*\r?\n/,'');
sdk=sdk.replace(/function documentManifests\(\): DocumentManifest\[\] \{[\s\S]*?\n\}/,'const manifests: DocumentManifest[] = [];\nfunction documentManifests() { return manifests; }');
sdk=sdk.replace(/  try \{ sessionStorage\.setItem[^\n]+\n/,'  manifests.splice(0, manifests.length, ...documents);\n');
const start=sdk.indexOf('async function flush('),end=sdk.indexOf('function pointerPayload(',start);
if(start<0||end<0)throw Error('SDK transport boundaries changed');
sdk=sdk.slice(0,start)+`async function flush(_closing = false) {
  if (capturePaused) return;
  if (inFlight && !_closing) { await inFlightCompletion; return; }
  if(_closing && inFlight) queue=[...inFlight,...queue];
  const events = queue.splice(0,_closing?queue.length:100); if (!events.length) return;
  inFlight=events; inFlightCompletion=new Promise(resolve=>{resolveFlight=resolve});
  const body:any={batchId:createId(),pageViewId,batchSequence:++batchSequence,
    firstSequence:events[0].sequence,lastSequence:events.at(-1)!.sequence,
    dataVersion:captureDataVersion,sentAt:new Date().toISOString(),retryCount,
    delivery:{transport:'fetch',unconfirmedBeaconAttempts:0},
    pointerSampling:{documentId,mode:'fixed_interval',intervalMs:100,frequencyHz:10,observed:observedPointerMoves,
      sampled:sampledPointerMoves,timerTicks,skippedUnknownPosition,skippedHidden,delayedTicks,maxTickGapMs},
    dropped:{pointerMove:droppedPointerMoves,scroll:droppedScrollEvents,capacity:droppedCapacity},events};
  while(!_closing&&new Blob([JSON.stringify(body)]).size>512*1024&&events.length>1){
    queue=[...events.splice(Math.ceil(events.length/2)),...queue];body.lastSequence=events.at(-1)!.sequence;
  }
  try {
    const result=await chrome.runtime.sendMessage({type:_closing?'capture_closing':'capture_batch',body,sessionId:captureSessionId});
    if(result?.paused===true){pauseTelemetry();return;}
    const ack=result?.ack; const counts=[ack?.accepted,ack?.duplicateCount,ack?.rejectedCount];
    if(result?.ok!==true||ack?.committed!==true||!counts.every(n=>Number.isSafeInteger(n)&&n>=0)
      ||counts.reduce((a,b)=>a+b,0)!==events.length||ack.rejectedCount!==0)throw Error('no committed acknowledgement');
    retryCount=0;
  }catch{
    retryCount++;if(!capturePaused)queue=[...events,...queue];
    if(queue.length>MAX_QUEUE){droppedCapacity+=queue.length-MAX_QUEUE;queue=queue.slice(-MAX_QUEUE);}
  }finally{inFlight=null;resolveFlight?.();resolveFlight=undefined;}
}
`+sdk.slice(end);
sdk=sdk.replace(/    const response = await fetch\("\/api\/client-info",[^\n]+\n    if \(await pauseIfRejected\(response\)\) persistPending\(\);\r?\n/,`    const result=await chrome.runtime.sendMessage({type:'capture_snapshot',body:snapshot,sessionId:captureSessionId});
    if(result?.paused===true){pauseTelemetry();return;}\n    if(result?.ok!==true) throw Error('snapshot not committed');\n`);
sdk=sdk.replace('  window.__tracecartFinalize = finalizeTelemetry;','');
sdk=sdk.replace(/  try \{\r?\n    const parsed = JSON\.parse\(localStorage[\s\S]*?  void submitBrowserSnapshot\(\);/,'  void submitBrowserSnapshot();');
if(/localStorage|sessionStorage|__tracecartFinalize|sendBeacon|fetch\(/.test(sdk))throw Error('Page transport/storage/global leaked: '+sdk.match(/.{0,50}(localStorage|sessionStorage|__tracecartFinalize|sendBeacon|fetch\().{0,80}/g));
const bootstrap=`
const businessRoute=()=>/^\\/(?:$|search$|product\\/[^/]+$|cart$|checkout$|favorites$|compare$|orders$|order\\/[^/]+$|service$|payment\\/.*$)/.test(location.pathname);
let active=false,checked=false,checking=false;
let captureSessionId;
// The page module can issue its first API request while the worker resolves capture mode.
const earlyNetwork=[];
function rememberNetwork(event){
 if(typeof event.detail==="string" && event.detail.length<=12000 && earlyNetwork.length<64)earlyNetwork.push(event.detail);
}
function stopBuffer(){window.removeEventListener(BROWSER_NETWORK_EVENT,rememberNetwork);earlyNetwork.length=0;}
window.addEventListener(BROWSER_NETWORK_EVENT,rememberNetwork);
setTimeout(stopBuffer,10000);
async function inspectRoute(){
 if(capturePaused){clearInterval(routeTimer);return;}
 if(!checked){
  if(checking||!businessRoute())return;checking=true;
  try{const mode=await chrome.runtime.sendMessage({type:'capture_enabled'});if(mode?.enabled===false){stopBuffer();clearInterval(routeTimer);return;}if(mode?.enabled!==true)return;
   captureSessionId=mode.sessionId;captureDataVersion=mode.dataVersion;checked=true;}
  finally{checking=false;}
 }
 if(document.readyState==='loading'&&!document.querySelector('meta[name="browser-page-context"]'))return;
 if(!active&&businessRoute()&&document.documentElement){active=true;trackPageView(location.pathname+location.search);initTelemetry();
  for(const raw of earlyNetwork){try{trackNetwork(JSON.parse(raw));}catch{}}
  stopBuffer();
 }
 else if(active&&!documentEnded&&businessRoute())trackPageView(location.pathname+location.search);
}
const routeTimer=setInterval(()=>void inspectRoute().catch(()=>{}),100);void inspectRoute().catch(()=>{});
chrome.runtime.onMessage.addListener((message,_sender,reply)=>{
 if(message?.type!=='finalize_capture')return;
 if(!active){reply({confirmed:false,documents:[],reason:'collector_not_started'});return;}
 finalizeTelemetry().then(reply,error=>reply({confirmed:false,error:String(error)}));return true;
});
`;
const source=`(()=>{const createId=()=>crypto.randomUUID();\n${strip(versions)}\n${strip(browserPage)}\n${fingerprint}\n${sdk}\n${bootstrap}\n})();`;
const result=await transformWithOxc(source,'content.ts',{target:'es2022'});
await writeFile(path.join(dest,'content.js'),result.code);
await writeFile(path.join(dest,'config.js'),`globalThis.COLLECTOR_ORIGIN=${JSON.stringify(origin)};\n(()=>{${strip(versions)}\nglobalThis.DATA_VERSION=DATA_VERSION;})();\nglobalThis.TRACECART_RUNTIME_DATA_VERSION=true;\n`);
await copyFile(path.join(here,'worker.js'),path.join(dest,'worker.js'));
await writeFile(path.join(dest,'manifest.json'),JSON.stringify({manifest_version:3,name:'Browser session recorder',version:'1.0.0',permissions:['storage'],host_permissions:[origin+'/*'],background:{service_worker:'worker.js'},content_scripts:[{matches:[origin+'/*'],js:['content.js'],run_at:'document_start',world:'ISOLATED'}]},null,2));
console.log(dest);
