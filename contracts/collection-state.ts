import type { ResearchRecord } from "./research";

/** HTTP导航不是采集恢复证据；兼容旧记录时，必须已有新的真实文档事件才能撤销末尾。 */
export function effectiveResumptions(rows: ResearchRecord[]) {
  return rows.filter(row => {
    if (row.kind !== "collection_resumed") return false;
    if (row.data.documentId !== "navigation") return true;
    const previous = rows.find(item => item.kind === "collection_completed" && (item.data.completionId ?? item.id) === row.data.previousCompletionId && item.sessionId === row.sessionId);
    if (!previous) return false;
    const documents = Array.isArray(previous.data.documents) ? previous.data.documents as Array<{documentId:string}> : [];
    const known = new Set(documents.map(doc => doc.documentId));
    return rows.some(item => item.kind === "trajectory" && item.sessionId === row.sessionId && item.occurredAt >= previous.occurredAt
      && typeof item.data.documentId === "string" && item.data.documentId !== "" && !known.has(item.data.documentId));
  });
}
export function activeCompletion(rows: ResearchRecord[]) {
  const revoked = new Set(effectiveResumptions(rows).map(row => row.data.previousCompletionId));
  return rows.filter(row => row.kind === "collection_completed" && !revoked.has(row.data.completionId ?? row.id))
    .sort((a,b) => a.occurredAt.localeCompare(b.occurredAt)).at(-1);
}

/** 请求按实际开始/结束窗口进入研究导出，结束后的普通访问仅作审计。 */
export function requestWindows(rows: ResearchRecord[]) {
  const groups=new Map<string,ResearchRecord[]>();
  for(const row of rows){const group=groups.get(row.sessionId) ?? [];group.push(row);groups.set(row.sessionId,group);}
  const windows=new Map<string,{start:number;end:number}>();
  for(const [sessionId,group] of groups){
    const start=group.filter(row=>row.kind==="collection_started").sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))[0];
    const end=activeCompletion(group);
    if(start && end)windows.set(sessionId,{start:Date.parse(String(start.data.startedAt ?? start.occurredAt)),end:Date.parse(String(end.data.completedAt ?? end.occurredAt))});
  }
  return windows;
}
export function requestInWindow(row: ResearchRecord, windows: Map<string,{start:number;end:number}>) {
  if(!["request","post_collection_request"].includes(row.kind))return false;
  const window=windows.get(row.sessionId);if(!window)return true;
  const arrived=Date.parse(String(row.data.appReceivedAt ?? row.occurredAt));
  // 首页响应完成后才写开始标记，首请求的入库时刻仍属于本轮窗口。
  const recorded=Date.parse(row.occurredAt);
  return arrived<=window.end && recorded>=window.start;
}
