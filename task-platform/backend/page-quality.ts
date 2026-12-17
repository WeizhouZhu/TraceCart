import type { ResearchRecord } from "../../contracts/research";
import {requestInWindow,requestWindows} from "../../contracts/collection-state";

const id = (value:unknown) => typeof value === "string" && value.trim().length > 0;
export function pageQuality(records:ResearchRecord[], sessionId:string) {
  const windows=requestWindows(records);
  const requests=records.filter(r=>requestInWindow(r,windows));
  const events=records.filter(r=>r.kind==="trajectory");
  const details=[...requests,...events];
  const linked=(r:ResearchRecord)=>id(r.data.documentId)&&id(r.data.pageViewId);
  const pages=new Map<unknown,{doc:unknown,seq:number,prev:unknown}>();
  const order=new Set<string>();
  let topology=true;
  for(const {data:d} of events) {
    if(d.eventType!=="page_view") continue;
    try {
      const info=JSON.parse(String(d.payloadJson));
      const seq=info.pageSequence;
      const key=JSON.stringify([d.documentId,seq]);
      if(!Number.isSafeInteger(seq)||seq<1||pages.has(d.pageViewId)||order.has(key)) topology=false;
      order.add(key);
      pages.set(d.pageViewId,{doc:d.documentId,seq,prev:info.previousPageViewId});
    } catch { topology=false; }
  }
  for(const page of pages.values()){
    const prev=pages.get(page.prev);
    if(page.seq===1 ? page.prev!=null : !prev||prev.doc!==page.doc||prev.seq!==page.seq-1) topology=false;
  }
  const api=requests.filter(r=>r.data.linkageEvidence!=="server_document")
    .sort((a,b)=>Number(a.data.clientRequestSequence)-Number(b.data.clientRequestSequence));
  const last=new Map<unknown,unknown>(), seq=new Map<unknown,number>(), seen=new Set<unknown>();
  const sequence=api.every(({data:d})=>{
    const next=(seq.get(d.documentId)??0)+1;
    if(!id(d.clientRequestId)||seen.has(d.clientRequestId)||d.clientRequestSequence!==next
      ||(d.previousClientRequestId??undefined)!==last.get(d.pageViewId)) return false;
    seen.add(d.clientRequestId);
    last.set(d.pageViewId,d.clientRequestId);
    seq.set(d.documentId,next);
    return true;
  });
  return {
    request_page_complete:requests.length>0&&requests.every(linked),
    trajectory_page_complete:events.length>0&&events.every(linked),
    session_consistency:id(sessionId)&&details.every(r=>r.sessionId===sessionId&&r.data.sessionId===sessionId),
    page_reference_integrity:details.every(({data:d})=>pages.has(d.pageViewId)&&pages.get(d.pageViewId)?.doc===d.documentId),
    page_topology_integrity:pages.size>0&&topology,
    request_sequence_integrity:sequence,
  };
}
