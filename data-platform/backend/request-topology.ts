/** 只导出有观测端点的关系；请求先后顺序不解释为业务因果依赖。 */
export interface TopologyRequest {
  sessionId: string; requestId: string; clientRequestId?: string;
  documentId?: string; pageViewId?: string; previousPageViewId?: string;
  pageSequence?: number; pageRoute?: string; documentRequestId?: string;
  clientRequestSequence?: number; previousClientRequestId?: string; linkageEvidence?: string;
}
interface TopologyEvent { sessionId: string; pageViewId: string; eventType: string; route: string; payloadJson: string }

export function observedRequestTopology(requests: TopologyRequest[], events: TopologyEvent[]) {
  const pages = new Map<string, { session_id: string; document_id: string; page_view_id: string;
    page_route?: string; page_sequence?: number; previous_page_view_id?: string; document_request_id?: string }>();
  const pageKey = (s: string, d: string, p: string) => JSON.stringify([s, d, p]);
  function page(session: string, row: Partial<TopologyRequest>) {
    if (!row.documentId || !row.pageViewId) return;
    const key = pageKey(session, row.documentId, row.pageViewId);
    const prior = pages.get(key);
    pages.set(key, { session_id: session, document_id: row.documentId, page_view_id: row.pageViewId,
      page_route: row.pageRoute ?? prior?.page_route, page_sequence: row.pageSequence ?? prior?.page_sequence,
      previous_page_view_id: row.previousPageViewId ?? prior?.previous_page_view_id,
      document_request_id: row.documentRequestId ?? prior?.document_request_id });
  }
  for (const r of requests) page(r.sessionId, r);
  for (const event of events) {
    if (event.eventType !== "page_view") continue;
    try {
      const p = JSON.parse(event.payloadJson);
      if (typeof p.documentId === "string" && p.documentId && typeof event.pageViewId === "string") {
        page(event.sessionId, { documentId: p.documentId, pageViewId: event.pageViewId,
          pageRoute: event.route.split(/[?#]/)[0], pageSequence: typeof p.pageSequence === "number" ? p.pageSequence : undefined,
          previousPageViewId: typeof p.previousPageViewId === "string" ? p.previousPageViewId : undefined,
          documentRequestId: typeof p.documentRequestId === "string" ? p.documentRequestId : undefined });
      }
    } catch { /* 历史 payload 不可解析时保留原表，不伪造边。 */ }
  }
  const uniqueRequests = new Map<string, TopologyRequest | null>();
  for (const r of requests) {
    if (!r.clientRequestId) continue;
    const key = JSON.stringify([r.sessionId, r.clientRequestId]);
    uniqueRequests.set(key, uniqueRequests.has(key) ? null : r);
  }
  const requestEdges: Array<{ session_id: string; document_id: string; page_view_id: string;
    source_client_request_id: string; target_client_request_id: string; relation: string; evidence: string }> = [];
  for (const r of requests) {
    if (!r.clientRequestId || !r.previousClientRequestId || !r.documentId || !r.pageViewId) continue;
    const prior = uniqueRequests.get(JSON.stringify([r.sessionId, r.previousClientRequestId]));
    const current = uniqueRequests.get(JSON.stringify([r.sessionId, r.clientRequestId]));
    if (current !== r || !prior || prior.documentId !== r.documentId || prior.pageViewId !== r.pageViewId
      || !prior.clientRequestSequence || !r.clientRequestSequence || prior.clientRequestSequence >= r.clientRequestSequence) continue;
    requestEdges.push({ session_id: r.sessionId, document_id: r.documentId, page_view_id: r.pageViewId,
      source_client_request_id: prior.clientRequestId!, target_client_request_id: r.clientRequestId,
      relation: "same_page_start_order", evidence: "client_reported_context" });
  }
  const pageEdges: Array<{ session_id: string; document_id: string; source_page_view_id: string;
    target_page_view_id: string; relation: string; evidence: string }> = [];
  for (const node of pages.values()) {
    if (!node.previous_page_view_id) continue;
    const prior = pages.get(pageKey(node.session_id, node.document_id, node.previous_page_view_id));
    if (!prior || !prior.page_sequence || !node.page_sequence || prior.page_sequence >= node.page_sequence) continue;
    pageEdges.push({ session_id: node.session_id, document_id: node.document_id,
      source_page_view_id: prior.page_view_id, target_page_view_id: node.page_view_id,
      relation: "same_document_page_transition", evidence: "client_reported_context" });
  }
  return { pages: [...pages.values()], requestEdges, pageEdges };
}
