import { activeCompletion, effectiveResumptions } from "../../contracts/collection-state";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { StoredSession } from "../../contracts/runtime";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import type { TaskInstance } from "../../contracts/task";
import { reviewAgentContext } from "./context-review";

export interface LifecycleStore {
  saveVerdict?(verdict: TaskVerdict): void;
  getTask(id: string): TaskInstance | null;
  records(taskId: string): ResearchRecord[];
  transaction<T>(write: () => T): T;
}
export interface LifecycleDependencies {
  store: LifecycleStore;
  sessions: ReadonlyMap<string, StoredSession>;
  authorize(request: FastifyRequest, task: TaskInstance): boolean;
  businessVerdict(task: TaskInstance, records: ResearchRecord[]): TaskVerdict;
  finalVerdict(task: TaskInstance, records: ResearchRecord[]): TaskVerdict;
  record(session: StoredSession, kind: string, data: Record<string, unknown>): unknown;
  now(): string;
  isCollectionActive?(session: StoredSession): boolean;
}
export interface DocumentCompletion { documentId: string; finalSequence: number; eventCount: number }
const HUMAN_CLOSE_GRACE_MS = 10_000;

/** 结束仅承认已入库的逐文档连续序列；不可用客户端“已发送”替代确认。 */
export function completeCollection(deps: LifecycleDependencies, session: StoredSession, documents: DocumentCompletion[], origin: string) {
  const taskId = session.collectionTaskId!;
  const rows = deps.store.records(taskId).filter(row => row.sessionId === session.sessionId);
  const invalidated = new Set(effectiveResumptions(rows).map(row => row.data.previousCompletionId));
  const existing = rows.find(row => row.kind === "collection_completed" && !invalidated.has(row.data.completionId ?? row.id));
  if (existing) return existing.data;
  if (!rows.some(row => row.kind === "collection_started")) throw new Error("collection has not started");
  if ((!documents.length && deps.store.getTask(taskId)?.sourceSubtype !== "script.http_client") || documents.length > 100) throw new Error("document manifest required");
  const ids = new Set<string>();
  for (const doc of documents) {
    if (!doc.documentId || ids.has(doc.documentId) || !Number.isSafeInteger(doc.finalSequence) || doc.finalSequence < 1
      || doc.finalSequence !== doc.eventCount) throw new Error("invalid document manifest");
    ids.add(doc.documentId);
    const events = rows.filter(row => row.kind === "trajectory" && row.data.documentId === doc.documentId);
    const sequences = new Set(events.map(row => Number(row.data.sequence)));
    const terminal = events.find(row => row.data.eventType === "document_end" && Number(row.data.sequence) === doc.finalSequence);
    let endPayload: Record<string, unknown> = {};
    try { endPayload = JSON.parse(String(terminal?.data.payloadJson ?? "{}")); } catch { /* 缺有效结束记录时拒绝完成。 */ }
    if (!terminal || endPayload.finalSequence !== doc.finalSequence || endPayload.eventCount !== doc.eventCount) throw new Error("document end marker missing");
    if (sequences.size !== doc.finalSequence || events.length !== doc.eventCount
      || [...sequences].some(value => !Number.isSafeInteger(value) || value < 1 || value > doc.finalSequence)) throw new Error("document sequence incomplete");
    if (origin === "browser_pagehide_received" && endPayload.priorityClose === true) {
      const deadline = Date.parse(String(terminal.data.serverReceivedAt)) + HUMAN_CLOSE_GRACE_MS;
      if (!events.every(event => Date.parse(String(event.data.serverReceivedAt)) <= deadline)) {
        throw new Error("document close delivery timed out");
      }
    }
  }
  const actualIds = new Set(rows.filter(row => row.kind === "trajectory").map(row => String(row.data.documentId ?? "")));
  if ([...actualIds].some(id => !ids.has(id))) throw new Error("document manifest incomplete");
  const data = { taskId, sessionId: session.sessionId, completionId: randomUUID(), origin, terminalCandidate: origin === "browser_pagehide_received", documents,
    finalSequence: documents.reduce((sum, doc) => sum + doc.finalSequence, 0),
    eventCount: documents.reduce((sum, doc) => sum + doc.eventCount, 0), completedAt: deps.now() };
  deps.record(session, "collection_completed", data);
  return data;
}

/** 新文档恢复活动会撤销pagehide候选，避免正常导航被误认为整个采集结束。 */
export function resumeCollection(deps: LifecycleDependencies, session: StoredSession, documentId?: string) {
  if (session.sourceSubtype !== "human.manual") return;
  const rows = deps.store.records(session.collectionTaskId!).filter(row => row.sessionId === session.sessionId);
  const invalidated = new Set(effectiveResumptions(rows).map(row => row.data.previousCompletionId));
  for (const row of rows) if (row.kind === "collection_completed" && row.data.terminalCandidate === true
    && !invalidated.has(row.data.completionId ?? row.id)) {
    const docs = row.data.documents as DocumentCompletion[];
    if (documentId && docs.some(doc => doc.documentId === documentId)) continue;
    deps.record(session, "collection_resumed", { taskId: session.collectionTaskId, sessionId: session.sessionId,
      previousCompletionId: row.data.completionId ?? row.id, documentId: documentId ?? "navigation" });
  }
}

export function startCollection(deps: LifecycleDependencies, session: StoredSession) {
  const rows = deps.store.records(session.collectionTaskId!).filter(row => row.sessionId === session.sessionId);
  const existing = rows.find(row => row.kind === "collection_started");
  if (existing) return existing.data;
  const data = { taskId: session.collectionTaskId!, sessionId: session.sessionId, startedAt: deps.now() };
  deps.record(session, "collection_started", data);
  return data;
}

/** 控制面接口只供可信编排器，商城攻击期间不向执行者提供来源或采集提示。 */
export function registerCollectionLifecycle(routes: FastifyInstance, deps: LifecycleDependencies) {
  routes.get("/api/collection/context-review", async (request, reply) => {
    const taskId = String((request.query as Record<string, unknown>)?.taskId ?? "");
    const task = deps.store.getTask(taskId);
    if (!task || !deps.authorize(request, task)) return reply.code(403).send({ message: "操作未授权" });
    return reply.header("Cache-Control", "no-store").send({ taskId,
      reviews: deps.store.records(taskId).filter(row => row.kind === "agent_context_review").map(row => row.data) });
  });
  for (const action of ["start", "end", "context"] as const) routes.post(`/api/collection/${action}`, async (request, reply) => {
    const body = request.body as Record<string, unknown> | null;
    const task = deps.store.getTask(String(body?.taskId ?? ""));
    if (!task || !deps.authorize(request, task)) return reply.code(403).send({ message: "操作未授权" });
    const candidates = [...deps.sessions.values()].filter(session => session.collectionTaskId === task.id
      && (!body?.sessionId || session.sessionId === body.sessionId));
    if (candidates.length !== 1) return reply.code(409).send({ message: "需要唯一的已领取会话" });
    const session = candidates[0];
    try {
      return deps.store.transaction(() => {
        if (deps.isCollectionActive?.(session) === false) throw new Error("采集版本已切换，请领取新任务");
        if (action === "start") return { committed: true, ...startCollection(deps, session) };
        if (action === "end") {
          const result = completeCollection(deps, session, Array.isArray(body?.documents) ? body.documents as DocumentCompletion[] : [], "trusted_controller");
          deps.store.saveVerdict?.(deps.finalVerdict(task,deps.store.records(task.id)));
          return { committed: true, ...result };
        }
        if (task.label !== "ai") throw new Error("agent context requires an agent task");
        const rows = deps.store.records(task.id);
        const completion = activeCompletion(rows.filter(row => row.sessionId === session.sessionId));
        if (!completion || completion.data.terminalCandidate === true) throw new Error("collection has not ended");
        const runId = String(body?.runId ?? "");
        const sha256 = String(body?.sha256 ?? "");
        const content = body?.content;
        const partIndex = Number(body?.partIndex), partCount = Number(body?.partCount);
        if (!/^[a-zA-Z0-9._-]{1,100}$/.test(runId) || !/^[a-f0-9]{64}$/.test(sha256)
          || typeof content !== "string" || content.length > 256000 || !Number.isSafeInteger(partIndex)
          || !Number.isSafeInteger(partCount) || partCount < 1 || partCount > 512 || partIndex < 0 || partIndex >= partCount) throw new Error("invalid context part");
        const parts = rows.filter(row => row.kind === "agent_context_chunk" && row.sessionId === session.sessionId && row.data.runId === runId);
        if (parts.some(row => row.data.sha256 !== sha256 || row.data.partCount !== partCount)) throw new Error("context manifest conflict");
        const old = parts.find(row => row.data.partIndex === partIndex);
        if (old && old.data.content !== content) throw new Error("context part conflict");
        const data = { taskId: task.id, sessionId: session.sessionId, runId, sha256, partIndex, partCount, content };
        if (!old) { deps.record(session, "agent_context_chunk", data); parts.push({ id: "pending", taskId: task.id, sessionId: session.sessionId, kind: "agent_context_chunk", occurredAt: deps.now(), data }); }
        const archived = rows.some(row => row.kind === "agent_context_archive" && row.sessionId === session.sessionId && row.data.runId === runId);
        if (parts.length === partCount && !archived) {
          const json = parts.sort((a, b) => Number(a.data.partIndex) - Number(b.data.partIndex)).map(row => String(row.data.content)).join("");
          if (Buffer.byteLength(json) > 128 * 1024 * 1024 || createHash("sha256").update(json).digest("hex") !== sha256) throw new Error("context checksum mismatch");
          const context = JSON.parse(json); // 完整上下文必须是可恢复的 JSON，不以本地路径冒充已上传文件。
          deps.record(session, "agent_context_archive", { taskId: task.id, sessionId: session.sessionId, runId, sha256, partCount, byteCount: Buffer.byteLength(json) });
          // 与最终归档同事务写入；重传不重复审查，不自动删除或否决成功样本。
          deps.record(session, "agent_context_review", { taskId: task.id, sessionId: session.sessionId, runId, sha256,
            reviewedAt: deps.now(), ...reviewAgentContext(context) });
        }
        deps.store.saveVerdict?.(deps.finalVerdict(task,deps.store.records(task.id)));
        return { committed: true, archived: archived || parts.length === partCount, receivedParts: parts.length, partCount };
      });
    } catch (error) { return reply.code(409).send({ message: error instanceof Error ? error.message : "采集控制失败" }); }
  });
}
