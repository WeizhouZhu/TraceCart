import Fastify from "fastify";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { ResearchDatabase } from "../../runtime/research-db";
import type { StoredSession } from "../../contracts/runtime";
import type { TaskInstance } from "../../contracts/task";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import { registerCollectionLifecycle, completeCollection, resumeCollection } from "./collection-lifecycle";

test.each(["incomplete", "passed"] as const)("archives %s task context after collection ends", async status => {
  const directory = mkdtempSync(path.join(tmpdir(), "tracecart-lifecycle-"));
  const db = new ResearchDatabase(path.join(directory, "data.sqlite"));
  const app = Fastify();
  const task = { id: "task", batchId: "batch", label: "ai", sourceSubtype: "ai.visual_gui", scenarioId: "compare", issuedAt: new Date().toISOString() } as TaskInstance;
  db.issue(task, "digest", "2099-01-01");
  const session = { sessionId: "s", collectionTaskId: task.id, startedAt: task.issuedAt } as StoredSession;
  db.claim("digest", session);
  const successful = status === "passed";
  registerCollectionLifecycle(app, { store: db, sessions: new Map([[session.sessionId, session]]),
    authorize: request => request.headers.authorization === "Bearer trusted", now: () => new Date().toISOString(),
    businessVerdict: () => ({ status }) as TaskVerdict,
    finalVerdict: () => ({ taskId: task.id, verifiedAt: new Date().toISOString(), qualityPassed: successful, status }) as TaskVerdict,
    record: (_session, kind, data) => db.record(task.id, session.sessionId, kind, data) });
  const send = (action: string, payload: object, authorized = true) => app.inject({ method: "POST", url: "/api/collection/" + action,
    headers: authorized ? { authorization: "Bearer trusted" } : {}, payload: { taskId: task.id, ...payload } });
  try {
    expect((await send("start", {}, false)).statusCode).toBe(403);
    expect((await send("start", {})).json().committed).toBe(true);
    await send("start", {});
    expect(db.records(task.id).filter(row => row.kind === "collection_started")).toHaveLength(1);
    const json = JSON.stringify({ messages: [{ role: "assistant", content: "done" }], artifacts: [{ mimeType: "image/png", base64: "YWJj" }] });
    const sha256 = createHash("sha256").update(json).digest("hex");
    const part = { runId: "run", partCount: 2, sha256 };
    const firstPart = { ...part, partIndex: 0, content: json.slice(0, 20) };
    const documents = [{ documentId: "doc", finalSequence: 2, eventCount: 2 }];
    db.record(task.id, session.sessionId, "trajectory", { documentId: "doc", sequence: 1 });
    expect((await send("end", { documents })).statusCode).toBe(409);
    expect(db.records(task.id).some(row => row.kind === "collection_completed")).toBe(false);
    const beforeEnd = await send("context", firstPart);
    expect(beforeEnd.statusCode).toBe(409);
    expect(beforeEnd.json()).toEqual({ message: "collection has not ended" });
    expect(db.records(task.id).some(row => row.kind === "agent_context_chunk")).toBe(false);
    db.record(task.id, session.sessionId, "trajectory", { documentId: "doc", sequence: 2, eventType: "document_end", payloadJson: JSON.stringify({ finalSequence: 2, eventCount: 2 }) });
    expect((await send("end", { documents })).json()).toMatchObject({ committed: true, eventCount: 2 });
    expect((await send("context", { ...part, partIndex: 1, content: json.slice(20) })).json().archived).toBe(false);
    expect((await send("context", firstPart)).json().archived).toBe(true);
    expect((await send("context", firstPart)).json().archived).toBe(true);
    expect(db.records(task.id).filter(row => row.kind === "agent_context_archive")).toHaveLength(1);
    expect(db.records(task.id).filter(row => row.kind === "agent_context_review")).toHaveLength(1);
    expect(db.db.prepare("SELECT is_valid, validity_reason FROM sessions WHERE id = ?").get(session.sessionId))
      .toMatchObject({ is_valid: Number(successful), validity_reason: successful ? "passed" : "task_not_passed" });
    const reviews = await app.inject({ url: "/api/collection/context-review?taskId=" + task.id, headers: { authorization: "Bearer trusted" } });
    expect(reviews.json().reviews[0]).toMatchObject({ runId: "run", sha256, automaticExclusion: false, decision: "retain", scannedResponses: 1 });
    expect((await app.inject({ url: "/api/collection/context-review?taskId=" + task.id })).statusCode).toBe(403);
    expect((await send("context", { ...part, partIndex: 0, content: "conflict" })).statusCode).toBe(409);
  } finally { await app.close(); db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("human navigation revokes a pagehide candidate and a later complete document can end again", () => {
  const rows: any[] = [];
  const session = { sessionId: "s", collectionTaskId: "t", sourceSubtype: "human.manual" } as StoredSession;
  const deps = { store: { records: () => rows, getTask: () => ({ sourceSubtype: "human.manual" } as TaskInstance), transaction: (fn: any) => fn() },
    sessions: new Map(), authorize: () => true, businessVerdict: () => ({ status: "passed" } as TaskVerdict), finalVerdict: () => ({ status: "passed" } as TaskVerdict), now: () => "2026-12-02T00:00:00Z",
    record: (_session: StoredSession, kind: string, data: any) => rows.push({ id: String(rows.length), taskId: "t", sessionId: "s", kind, data }) };
  rows.push({ kind: "collection_started", sessionId: "s", data: {} }, { kind: "trajectory", sessionId: "s", data: { documentId: "one", sequence: 1, eventType: "document_end", payloadJson: JSON.stringify({ finalSequence: 1, eventCount: 1 }) } });
  const one = { documentId: "one", finalSequence: 1, eventCount: 1 };
  const first = completeCollection(deps, session, [one], "browser_pagehide_received");
  expect(first.terminalCandidate).toBe(true);
  resumeCollection(deps, session, "one");
  expect(rows.filter(row => row.kind === "collection_resumed")).toHaveLength(0);
  resumeCollection(deps, session, "two");
  expect(rows.find(row => row.kind === "collection_resumed").data.previousCompletionId).toBe(first.completionId);
  rows.push({ kind: "trajectory", sessionId: "s", data: { documentId: "two", sequence: 1, eventType: "document_end", payloadJson: JSON.stringify({ finalSequence: 1, eventCount: 1 }) } });
  const second = completeCollection(deps, session, [one, { documentId: "two", finalSequence: 1, eventCount: 1 }], "browser_pagehide_received");
  expect(second.completionId).not.toBe(first.completionId);
  expect(second.eventCount).toBe(2);
});

test.each([999, 1000, 1001, 10000, 10001])("human close accepts missing trajectory after %i ms only within the delivery window", delay => {
  const received = Date.parse("2026-12-02T00:00:00.000Z");
  const session = { sessionId: "s", collectionTaskId: "t", sourceSubtype: "human.manual" } as StoredSession;
  const rows: ResearchRecord[] = [];
  const write = (kind: string, data: Record<string, unknown>) => {
    rows.push({ id: String(rows.length), taskId: "t", sessionId: "s", kind, data, occurredAt: new Date(received).toISOString() });
  };
  const deps = { store: { records: () => rows, getTask: () => ({ sourceSubtype: "human.manual" } as TaskInstance), transaction: <T>(fn: () => T) => fn() },
    sessions: new Map(), authorize: () => true, businessVerdict: () => ({ status: "passed" } as TaskVerdict),
    finalVerdict: () => ({ status: "passed" } as TaskVerdict), now: () => new Date(received + delay).toISOString(),
    record: (_session: StoredSession, kind: string, data: Record<string, unknown>) => write(kind, data) };
  const documents = [{ documentId: "doc", finalSequence: 2, eventCount: 2 }];
  const complete = () => completeCollection(deps, session, documents, "browser_pagehide_received");
  write("collection_started", {});
  write("trajectory", { documentId: "doc", sequence: 2, eventType: "document_end", serverReceivedAt: new Date(received).toISOString(),
    payloadJson: JSON.stringify({ finalSequence: 2, eventCount: 2, priorityClose: true }) });
  expect(complete).toThrow("document sequence incomplete");
  write("trajectory", { documentId: "doc", sequence: 1, serverReceivedAt: new Date(received + delay).toISOString() });
  if (delay <= 10000) expect(complete()).toMatchObject({ eventCount: 2 });
  else {
    expect(complete).toThrow("document close delivery timed out");
    expect(rows.some(row => row.kind === "collection_completed")).toBe(false);
  }
});
