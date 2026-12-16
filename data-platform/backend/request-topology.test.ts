import { expect, test } from "vitest";
import { observedRequestTopology } from "./request-topology";
import type { TopologyRequest } from "./request-topology";

test("topology keeps same-page initiation order, excludes cross-session/pages and missing or duplicate endpoints", () => {
  const a: TopologyRequest = { sessionId: "s", requestId: "r1", clientRequestId: "c1", documentId: "doc", pageViewId: "p1", pageSequence: 1, clientRequestSequence: 1 };
  const b = { ...a, requestId: "r2", clientRequestId: "c2", previousClientRequestId: "c1", clientRequestSequence: 2 };
  const next = { ...a, requestId: "r3", clientRequestId: "c3", pageViewId: "p2", previousPageViewId: "p1", pageSequence: 2, previousClientRequestId: "c1", clientRequestSequence: 3 };
  const missing = { ...b, clientRequestId: "c4", previousClientRequestId: "missing" };
  const other = { ...b, sessionId: "other" };
  const result = observedRequestTopology([a, b, next, missing, other], []);
  expect(result.requestEdges).toEqual([expect.objectContaining({ source_client_request_id: "c1", target_client_request_id: "c2", relation: "same_page_start_order" })]);
  expect(result.pageEdges).toEqual([expect.objectContaining({ source_page_view_id: "p1", target_page_view_id: "p2" })]);
  expect(observedRequestTopology([a, { ...a }, b], []).requestEdges).toEqual([]);
  expect(observedRequestTopology([{ sessionId: "old", requestId: "old" }], []).pages).toEqual([]);
});
