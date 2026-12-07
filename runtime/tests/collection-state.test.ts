import {expect,it} from "vitest";
import {activeCompletion,effectiveResumptions,requestInWindow,requestWindows} from "../../contracts/collection-state";
import type {ResearchRecord} from "../../contracts/research";
const row=(id:string,kind:string,second:number,data:Record<string,unknown>={}):ResearchRecord=>({id,kind,taskId:"t",sessionId:"s",occurredAt:new Date(Date.UTC(2026,11,5,0,0,second)).toISOString(),data});
const original=()=>[row("start","collection_started",0),row("old","trajectory",1,{documentId:"one"}),row("end","collection_completed",10,{completionId:"closed",documents:[{documentId:"one"}]})];
it("结束后只有HTTP导航的旧撤销记录不否定真实末尾",()=>{
 const rows=[...original(),row("nav","collection_resumed",12,{previousCompletionId:"closed",documentId:"navigation"}),row("late","request",13)];
 expect(effectiveResumptions(rows)).toEqual([]);expect(activeCompletion(rows)?.id).toBe("end");
 rows.push(row("late-old-doc","trajectory",14,{documentId:"one"}));expect(activeCompletion(rows)?.id).toBe("end");
});
it("实际新文档活动仍撤销旧末尾，不能把正常导航当作整个采集结束",()=>{
 const rows=[...original(),row("nav","collection_resumed",12,{previousCompletionId:"closed",documentId:"navigation"}),row("new","trajectory",11,{documentId:"two"})];
 expect(effectiveResumptions(rows)).toHaveLength(1);expect(activeCompletion(rows)).toBeUndefined();
 rows.push(row("end2","collection_completed",20,{completionId:"closed2",documents:[{documentId:"one"},{documentId:"two"}]}));expect(activeCompletion(rows)?.id).toBe("end2");
});
it("新文档事务里的明确恢复证据有效，不依赖后来插入事件的先后顺序",()=>{
 const rows=[...original(),row("resume","collection_resumed",12,{previousCompletionId:"closed",documentId:"two"})];expect(activeCompletion(rows)).toBeUndefined();
});
it("研究请求包含跨越开始的请求，结束之后才发起的访问仅作审计",()=>{
 const rows=original(),windows=requestWindows(rows);
 expect(requestInWindow(row("late","request",15),windows)).toBe(false);
 expect(requestInWindow(row("during","request",5),windows)).toBe(true);
 expect(requestInWindow(row("boundary","request",1,{appReceivedAt:new Date(Date.UTC(2026,11,4,23,59,59)).toISOString()}),windows)).toBe(true);
 expect(requestInWindow(row("post","post_collection_request",15),windows)).toBe(false);
 rows.push(row("resume","collection_resumed",12,{previousCompletionId:"closed",documentId:"two"}),row("end2","collection_completed",20));
 expect(requestInWindow(row("continued","post_collection_request",15),requestWindows(rows))).toBe(true);
});
