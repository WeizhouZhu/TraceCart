import {test,expect} from "vitest";
import {pageQuality} from "./page-quality";
import type {ResearchRecord} from "../../contracts/research";

function sample(){
  const rows:ResearchRecord[]=[];
  function append(kind:string,data:Record<string,unknown>){
    rows.push({id:String(rows.length),kind,taskId:"t",sessionId:"s",occurredAt:"2026-12-17T00:00:00Z",
      data:{sessionId:"s",documentId:"d",pageViewId:"p",...data}});
  }
  append("trajectory",{eventType:"page_view",payloadJson:'{"pageSequence":1}'});
  append("request",{linkageEvidence:"server_document"});
  append("request",{clientRequestSequence:1,clientRequestId:"r"});
  append("trajectory",{eventType:"page_view",pageViewId:"q",payloadJson:'{"pageSequence":2,"previousPageViewId":"p"}'});
  return rows;
}
test("V10 document seed and client requests share a page",()=>{
  expect(Object.values(pageQuality(sample(),"s")).every(Boolean)).toBe(true);
});
test.each([
  [1,"pageViewId","","request_page_complete"],
  [0,"documentId",null,"trajectory_page_complete"],
  [2,"sessionId","other","session_consistency"],
  [2,"pageViewId","missing","page_reference_integrity"],
  [3,"payloadJson",'{"pageSequence":2,"previousPageViewId":"q"}',"page_topology_integrity"],
  [2,"clientRequestSequence",2,"request_sequence_integrity"],
] as const)("invalid ownership or sequence %s %s",(index,key,value,check)=>{
  const rows=sample();
  rows[index].data[key]=value;
  expect(pageQuality(rows,"s")[check]).toBe(false);
});
