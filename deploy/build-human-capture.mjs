import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {transformWithOxc} from 'vite';
// 共用10Hz采样和事件定义，仅替换人类授权后的页面传输；不打入商城公共资源。
const strip=s=>s.replace(/^import .*;\r?\n/gm,'').replace(/\bexport /g,'');
const versions=strip(await readFile('contracts/data-version.ts','utf8'));
const fingerprint=strip(await readFile('data-platform/sdk/fingerprint.ts','utf8'));
const browserPage=strip(await readFile('contracts/browser-page.ts','utf8'));
let sdk=strip(await readFile('data-platform/sdk/telemetry.ts','utf8'));
sdk=sdk.replace(/declare global \{ interface Window .*\r?\n/,'').replace('  window.__tracecartFinalize = finalizeTelemetry;','');
sdk=sdk.replace('batchId: createId(), pageViewId, batchSequence:', 'captureTransport: "human_page", expectedSessionId: humanSessionId, batchId: createId(), pageViewId, batchSequence:');
sdk=sdk.replace('JSON.stringify(snapshot)', 'JSON.stringify({...snapshot,captureTransport:"human_page",expectedSessionId:humanSessionId})');
// 待重传事件与文档清单只能在原任务中恢复，不能污染下一张任务票据。
sdk=sdk.replaceAll('"store.pending"','"human.pending."+humanSessionId').replaceAll('"store.documents"','"human.documents."+humanSessionId');
const bootstrap=`
captureDataVersion=humanDataVersion??DATA_VERSION;
const businessRoute=()=>/^\\/(?:$|search$|product\\/[^/]+$|cart$|checkout$|favorites$|compare$|orders$|order\\/[^/]+$|service$|payment\\/.*$)/.test(location.pathname);
// sessionStorage随任务标签页关闭而销毁；子页仅能向仍存活的任务页申请加入。
let authorized=sessionStorage.getItem('human.active.'+humanSessionId)==='1';
let channel;const nonce=crypto.randomUUID();
try{
 channel=new BroadcastChannel('human.task.'+humanSessionId);
 channel.onmessage=event=>{
  if(event.data?.type==='probe'&&authorized)channel.postMessage({type:'active',nonce:event.data.nonce});
  if(event.data?.type==='active'&&event.data.nonce===nonce){authorized=true;sessionStorage.setItem('human.active.'+humanSessionId,'1');}
 };
 window.addEventListener('pagehide',()=>channel.close(),{once:true});
}catch{/* 不支持跨页通道时，原任务标签页仍可通过自身授权采集。 */}
let active=false;
function inspect(){
 if(capturePaused||!businessRoute())return;
 if(!authorized){channel?.postMessage({type:'probe',nonce});return;}
 if(!active){active=true;trackPageView(location.pathname+location.search);initTelemetry(true);}
 else if(!documentEnded)trackPageView(location.pathname+location.search);
}
setInterval(inspect,100);inspect();
`;
const source=`(()=>{const createId=()=>crypto.randomUUID();\n${versions}\n${browserPage}\n${fingerprint}\n${sdk}\n${bootstrap}})();`;
const result=await transformWithOxc(source,'human-capture.ts',{target:'es2022'});
await mkdir('dist',{recursive:true});await writeFile('dist/human-capture.js',result.code);
