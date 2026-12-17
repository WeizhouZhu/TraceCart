import {startArchive,archiveStatus,downloadArchive} from "./archive";
import { summarySQL,unionStores,reviewEvidence } from "./mysql-review";
import { DATA_VERSION } from "../../contracts/data-version";
import { requestWindows, requestInWindow } from "../../contracts/collection-state";
import { createReadStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import type { TaskInstance } from "../../contracts/task";
import type { ScenarioSummary } from "../../contracts/review";
import { createParquetExport } from "./export";
import { normalizeBrowserSnapshot, normalizeTelemetryBatch } from "./telemetry";
import { requestWindowBounds, canonicalReviewScenario, getReviewDetail, getReviewTrajectory, listReviewTasks, type ReviewQueryStore, type ResolveCategoryName, type ResolveProductTitle } from "./admin-review";
import { REVIEW_DIMENSIONS, reviewAgentContext } from "./context-review";

/** 仅暴露采集/展示需要的存储能力；数据库连接仍由统一运行入口管理。 */
export interface DataStore extends ReviewQueryStore {
  deleteSample(taskId: string, reason: string): void;
  invalidateSample(taskId: string, reason: string, auditRequestId?: string): void;
  recordCounts(): Record<string, number>;
  transaction<T>(write: () => T): T;
  existingTelemetryEventIds(taskId: string, sessionId: string, eventIds: string[]): Set<string>;
  allRecords(): ResearchRecord[];
  allSessions<T>(): T[];
  listTasks(batchId?: string): TaskInstance[];
  getVerdict(taskId: string): TaskVerdict | null;
  getTask(taskId: string): TaskInstance | null;
  records(taskId: string): ResearchRecord[];
}
export interface DataRoutesDependencies {
  research: { collection: DataStore };
  researchSessions: ReadonlyMap<string, StoredSession>;
  requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void>;
  ensureCommerceSession(request: TraceRequest, reply: FastifyReply): Promise<StoredSession>;
  recordResearch(session: StoredSession, kind: string, data: Record<string, unknown>): unknown;
  persistResearchSession(session: StoredSession): void;
  activeCollectionRevision?(session: StoredSession): number | null;
  commercePage(pathname: string): boolean;
  now(): string;
  onDocumentActivity?(session: StoredSession, documentId: string): void;
  finishHumanCollection?(session: StoredSession): void;
  exportDirectory: string;
  scenarioSummaries: readonly ScenarioSummary[];
  resolveProductTitle: ResolveProductTitle;
  resolveCategoryName?: ResolveCategoryName;
}

/** 保持既有同源路由与处理顺序；本次隔离不引入平台间 HTTP 调用。 */
export function registerDataRoutes(routes: FastifyInstance, deps: DataRoutesDependencies) {
  const { research, researchSessions, requireAdmin, ensureCommerceSession, recordResearch,
    persistResearchSession, commercePage, now, exportDirectory, resolveProductTitle } = deps;
  const currentScenarios = deps.scenarioSummaries;
  const scenarioIds = currentScenarios.map((scenario) => scenario.id);
  const numberOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

  const paused = { code: "collection_paused", message: "采集版本已切换，请领取新任务" };

  // 插件前置会话握手沿用HttpOnly会话；不返回来源/任务/故障，不混入业务请求研究流。
  routes.get("/api/client-session", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const revision = session.collectionTaskId ? deps.activeCollectionRevision?.(session) : undefined;
    return reply.header("Cache-Control", "no-store").send({ sessionId: session.sessionId, ...(session.collectionTaskId ? {
      dataVersion: session.dataVersion ?? DATA_VERSION, collectionRevision: revision, paused: revision === null,
    } : {}), ...(session.humanCapture ? { captureTransport: "human_page" } : {}) });
  });

  routes.get("/api/admin/summary", { preHandler: requireAdmin }, async (_request, reply) => {
    const { start, end } = requestWindowBounds("s.task_id", "s.id");
    // 每个会话只计算一次请求窗口。其余计数从索引读取，单条 SQL 保证统计时点一致。
    const rows = research.collection.mysql ? research.collection.db.prepare(summarySQL).all() : research.collection.db.prepare(`WITH windows AS MATERIALIZED (
      SELECT s.id,s.task_id,s.sample_id,s.data_json,${start} AS start_at,${end} AS end_at
      FROM completed_sessions s WHERE s.is_valid=1
    )
    SELECT w.sample_id,w.data_json,t.data_json AS task,
      (SELECT COUNT(*) FROM records r WHERE r.task_id=w.task_id AND r.session_id=w.id
        AND r.kind IN ('request','post_collection_request') AND r.occurred_at>=w.start_at
        AND COALESCE(json_extract(r.data_json,'$.appReceivedAt'),r.occurred_at)<=w.end_at) AS requests,
      (SELECT COUNT(*) FROM records r WHERE r.task_id=w.task_id AND r.session_id=w.id AND r.kind='trajectory') AS trajectories,
      (SELECT COUNT(*) FROM records r WHERE r.task_id=w.task_id AND r.session_id=w.id AND r.kind='browser_snapshot') AS snapshots,
      (SELECT COUNT(*) FROM records r WHERE r.task_id=w.task_id AND r.session_id=w.id AND r.kind='telemetry_batch') AS batches
    FROM windows w JOIN tasks t ON t.id=w.task_id`).all();
    const currentSessions = rows.map(row => ({
      ...JSON.parse(String(row.data_json)) as StoredSession,
      requestCount: Number(row.requests), sampleId: String(row.sample_id),
      scenarioId: canonicalReviewScenario(JSON.parse(String(row.task))),
    }));
    const counts = { requests: 0, trajectories: 0, snapshots: 0, batches: 0 };
    for (const row of rows) {
      counts.requests += Number(row.requests);
      counts.trajectories += Number(row.trajectories);
      counts.snapshots += Number(row.snapshots);
      counts.batches += Number(row.batches);
    }
    const labels = { unlabeled: 0, human: 0, script: 0, ai: 0 };
    const subtypes: Record<string, number> = {};
    // 联合分布来自同一有效会话及其可信任务，不能由两个边际总数推算。
    const subtypeTasks: Record<string, Record<string, number>> = {};
    const taskTypes: Record<string, number> = { compare: 0, purchase: 0, coupon: 0, recovery_network: 0, recovery_stock: 0 };
    for (const session of currentSessions) {
      labels[session.label ?? "unlabeled"] += 1;
      const subtype = session.sourceSubtype ?? (session.label ? `${session.label}.legacy_unspecified` : "unlabeled");
      subtypes[subtype] = (subtypes[subtype] ?? 0) + 1;
      const taskType = session.scenarioId;
      taskTypes[taskType] = (taskTypes[taskType] ?? 0) + 1;
      const tasks = subtypeTasks[subtype] ??= {compare:0,purchase:0,coupon:0,recovery_network:0,recovery_stock:0};
      tasks[taskType] = (tasks[taskType] ?? 0) + 1;
    }
    const dates = currentSessions.flatMap((session) => [session.startedAt, session.endedAt]).filter(Boolean).sort();
    return reply.header("Cache-Control", "no-store").send({
      generatedAt: now(),
      totals: {
        sessions: currentSessions.length, requests: counts.requests, trajectories: counts.trajectories,
        browserSnapshots: counts.snapshots, telemetryBatches: counts.batches,
        labeledSessions: currentSessions.length, unlabeledSessions: 0,
      },
      database: "collection",
      labels, subtypes, subtypeTasks, taskTypes, timeRange: { first: dates[0] ?? null, last: dates.at(-1) ?? null },
      recentSessions: currentSessions.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50).map((session) => ({
        sessionId: session.sessionId, label: session.label, sourceSubtype: session.sourceSubtype ?? null,
        sampleId: session.sampleId, taskType: session.scenarioId, scenarioId: session.scenarioId, experimentId: session.experimentId ?? null,
        nickname: session.nickname ?? null, startedAt: session.startedAt, endedAt: session.endedAt,
        requestCount: session.requestCount, trajectoryCount: session.trajectoryCount,
      })),
    });
  });
  routes.get("/api/admin/export/:jobId", { preHandler: requireAdmin }, async (request,reply) =>
    reply.header("Cache-Control","no-store").send(await archiveStatus(exportDirectory,(request.params as {jobId:string}).jobId)));
  routes.post("/api/admin/export", { preHandler: requireAdmin }, async (_request,reply) => {
    if (research.collection.mysql) return reply.code(202).send(await startArchive(exportDirectory));
    const {records,taskRows,exportSessions,verdictRows} = research.collection.transaction(() => {
    const validSessions = research.collection.db.prepare("SELECT id,sample_id,data_json FROM completed_sessions WHERE is_valid=1").all();
    const sessionIds = new Set(validSessions.map(row => String(row.id)));
    const records = research.collection.allRecords().filter(row => sessionIds.has(row.sessionId));
    const taskIds = new Set(validSessions.map(row => JSON.parse(String(row.data_json)).collectionTaskId));
    const taskRows = research.collection.listTasks().filter(task => taskIds.has(task.id));
    // 样本指针来自持久列，保留原始UUID关联，不向冻结的会话JSON补写字段。
    const sampleIds = new Map(research.collection.db.prepare("SELECT id,sample_id AS sampleId FROM sessions").all()
      .map(row => [String(row.id), String(row.sampleId)]));
    const windows=requestWindows(records);
    const requestCounts=new Map<string,number>();
    for(const row of records)if(requestInWindow(row,windows))requestCounts.set(row.sessionId,(requestCounts.get(row.sessionId) ?? 0)+1);
    const exportSessions = validSessions.map(row => ({ ...JSON.parse(String(row.data_json)), requestCount:requestCounts.get(String(row.id)) ?? 0,sampleId: sampleIds.get(String(row.id)) ?? null }));
      return {records,taskRows,exportSessions,verdictRows:taskRows.flatMap(task => research.collection.getVerdict(task.id) ? [research.collection.getVerdict(task.id)!] : [])};
    });
    const windows=requestWindows(records);
    const byKind = (kind: string) => records.filter(row => kind === "request" ? requestInWindow(row,windows) : row.kind === kind).map(row => row.data);
    const result = await createParquetExport(exportDirectory, exportSessions, {
      requests: byKind("request"), trajectories: byKind("trajectory"),
      browserSnapshots: byKind("browser_snapshot"), telemetryBatches: byKind("telemetry_batch"),
      extraJsonl: {
        "tasks.ndjson": taskRows,
        "verdicts.ndjson": verdictRows,
        "business_ledger.ndjson": records.filter((row) => !["request", "trajectory", "browser_snapshot", "telemetry_batch"].includes(row.kind)),
      },
    } as unknown as NonNullable<Parameters<typeof createParquetExport>[2]>);
    return {
      archive: {
        ...result.archive,
        url: "/api/admin/files/" + encodeURIComponent(result.batch) + "/" + encodeURIComponent(result.archive.name),
      },
      files: result.files,
    };
  });
  routes.get("/api/admin/files/:batch/:file", { preHandler: requireAdmin }, async (request, reply) => {
    const { batch, file } = request.params as { batch: string; file: string };
    if (research.collection.mysql) return downloadArchive(exportDirectory,batch,file,request,reply);
    const expectedFile = `tracecart-export-${batch}.zip`;
    if (!/^[0-9TZ-]+$/.test(batch) || file !== expectedFile) {
      return reply.code(400).send({ message: "文件路径无效" });
    }
    const directory = path.join(exportDirectory, batch);
    const target = path.join(directory, file);
    try { await stat(target) } catch { return reply.code(404).send({ message: "导出文件不存在" }) }
    const stream = createReadStream(target);
    stream.on("close", () => { void rm(directory, { recursive: true, force: true }); });
    reply.header("Content-Type", "application/zip");
    reply.header("Content-Disposition", `attachment; filename="${file}"`);
    return reply.send(stream);
  });
  routes.get("/api/admin/review/scenarios", { preHandler: requireAdmin }, async (_request, reply) => {
    return reply.header("Cache-Control", "no-store").send(currentScenarios);
  });
  // 既有归档显式补审，仅管理员可用；不改写上下文、业务判定或既有审查历史。
  routes.post("/api/admin/review/context-review/rebuild", { preHandler: requireAdmin }, async (request, reply) => {
    const body = request.body as Record<string, unknown> | null;
    if (!Array.isArray(body?.taskIds) || !body.taskIds.length || body.taskIds.length > 100
      || body.taskIds.some(id => typeof id !== "string")) return reply.code(400).send({ message: "需要1至100个任务ID" });
    const results: { taskId: string; status: string; reviews?: number; message?: string }[] = [];
    for (const taskId of new Set(body.taskIds as string[])) {
      const task = research.collection.getTask(taskId);
      if (!task || task.label !== "ai") { results.push({ taskId, status: "skipped", message: "不是已存在的Agent任务" }); continue; }
      try { results.push((() => {
        const rows = research.collection.records(taskId);
        const archives = rows.filter(row => row.kind === "agent_context_archive");
        if (!archives.length) return { taskId, status: "skipped", message: "缺少完整归档" };
        let reviews = 0;
        for (const archive of archives) {
          if (rows.some(row => row.kind === "agent_context_review" && row.sessionId === archive.sessionId
            && row.data.sha256 === archive.data.sha256 && row.data.runId === archive.data.runId)) continue;
          const session = researchSessions.get(archive.sessionId);
          if (!session || session.collectionTaskId !== taskId) throw new Error("归档会话缺失");
          const chunks = rows.filter(row => row.kind === "agent_context_chunk" && row.sessionId === archive.sessionId
            && row.data.runId === archive.data.runId && row.data.sha256 === archive.data.sha256)
            .sort((a, b) => Number(a.data.partIndex) - Number(b.data.partIndex));
          if (chunks.length !== archive.data.partCount || chunks.some((row, index) => row.data.partIndex !== index
            || row.data.partCount !== archive.data.partCount || typeof row.data.content !== "string")) throw new Error("归档分片不完整");
          const json = chunks.map(row => row.data.content).join("");
          if (Buffer.byteLength(json) > 128 * 1024 * 1024 || Buffer.byteLength(json) !== archive.data.byteCount
            || createHash("sha256").update(json).digest("hex") !== archive.data.sha256) throw new Error("归档校验失败");
          // 大上下文解码和规则扫描在写事务之外进行，避免长时间占用采集库写锁。
          const data = { taskId, sessionId: session.sessionId, runId: archive.data.runId,
            sha256: archive.data.sha256, reviewedAt: now(), ...reviewAgentContext(JSON.parse(json)) };
          const inserted = research.collection.transaction(() => {
            const existing = research.collection.db.prepare("SELECT id FROM records WHERE task_id=? AND session_id=? AND kind='agent_context_review' AND json_extract(data_json,'$.runId')=? AND json_extract(data_json,'$.sha256')=? LIMIT 1")
              .get(taskId, session.sessionId, String(archive.data.runId), String(archive.data.sha256) );
            if (existing) return false;
            recordResearch(session, "agent_context_review", data);
            return true;
          });
          if (inserted) reviews++;
        }
        return { taskId, status: "reviewed", reviews };
      })()); } catch (error) { results.push({ taskId, status: "error", message: error instanceof Error ? error.message : "补审失败" }); }
    }
    return reply.header("Cache-Control", "no-store").send({ results });
  });
  routes.post("/api/admin/review/tasks/:id/context-review/decision", { preHandler: requireAdmin }, async (request, reply) => {
    const { id: taskId } = request.params as { id: string };
    const body = request.body as Record<string, unknown> | null;
    const decisions = ["retain", "separate_analysis", "exclude_from_primary", "pending"];
    const dimensions = body?.dimensions as Record<string, unknown> | undefined;
    if (!body || !decisions.includes(String(body.decision)) || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 2000
      || !dimensions || REVIEW_DIMENSIONS.some(key => !["confirmed", "uncertain", "not_observed"].includes(String(dimensions[key])))
      || typeof body.reviewId !== "string" || typeof body.sha256 !== "string") return reply.code(400).send({ message: "需要审查引用、理由、四维判断及有效决定" });
    const review = research.collection.records(taskId).find(row => row.id === body.reviewId && row.kind === "agent_context_review" && row.data.sha256 === body.sha256);
    const session = review && researchSessions.get(review.sessionId);
    if (!review || !session || session.collectionTaskId !== taskId) return reply.code(404).send({ message: "审查引用不存在或不属于该任务" });
    const data = { taskId, sessionId: session.sessionId, runId: review.data.runId, sha256: body.sha256,
      reviewId: review.id, decision: body.decision, reason: body.reason.trim(),
      dimensions: Object.fromEntries(REVIEW_DIMENSIONS.map(key => [key, dimensions[key]])),
      reviewedAt: now(), reviewer: "authenticated_administrator", auditRequestId: request.id,
      changesTaskVerdict: false, deletesData: false };
    research.collection.transaction(() => recordResearch(session, "agent_context_manual_review", data));
    return reply.header("Cache-Control", "no-store").send({ committed: true, review: data });
  });
  routes.get("/api/admin/review/tasks", { preHandler: requireAdmin }, async (request, reply) => {
    return reply.header("Cache-Control", "no-store").send(listReviewTasks(research.collection, request.query as Record<string, unknown>, scenarioIds, !["all","invalid"].includes(String((request.query as Record<string,unknown>).validation))));
  });
  // 样本编号是唯一会话入口，解析后仍沿用既有UUID关联，不变更外键。
  routes.get("/api/admin/review/samples/:sampleId", { preHandler: requireAdmin }, async (request, reply) => {
    const { sampleId } = request.params as { sampleId: string };
    if (!sampleId || sampleId.length > 80) return reply.code(400).send({ message: "样本编号无效" });
    const session = research.collection.mysql ? research.collection.db.prepare(unionStores("SELECT id AS sessionId,task_id AS taskId,sample_id AS sampleId FROM @db.sessions WHERE completed=1 AND is_delete=0 AND sample_id=? AND is_valid=1")).get(sampleId,sampleId) : research.collection.db.prepare("SELECT id AS sessionId,task_id AS taskId,sample_id AS sampleId FROM completed_sessions WHERE sample_id=? AND is_valid=1").get(sampleId);
    if (!session) return reply.code(404).send({ message: "样本编号不存在" });
    return reply.header("Cache-Control", "no-store").send({ ...session, collected: true });
  });
  routes.post("/api/admin/review/tasks/:id/delete", { preHandler: requireAdmin }, async (request, reply) => {
    const {id} = request.params as {id:string};
    if (research.collection.mysql && research.collection.db.prepare("SELECT 1 FROM tracecart_history.tasks WHERE id=?").get(id)) return reply.code(409).send({message:"历史样本只读"});
    const state = research.collection.db.prepare("SELECT is_delete FROM tasks WHERE id=?").get(id);
    if (!state) return reply.code(404).send({message:"样本不存在"});
    const raw = (request.body as {reason?:unknown} | null)?.reason;
    if (raw !== undefined && (typeof raw !== "string" || raw.length > 500)) return reply.code(400).send({message:"删除原因最长500字"});
    research.collection.deleteSample(id,typeof raw === "string" && raw.trim() ? raw.trim() : "管理员删除样本");
    return reply.header("Cache-Control","no-store").send({committed:true,isDelete:true});
  });
  routes.post("/api/admin/review/tasks/:id/invalidate", { preHandler: requireAdmin }, async (request, reply) => {
    const {id} = request.params as {id:string};
    if (research.collection.mysql && research.collection.db.prepare("SELECT 1 FROM tracecart_history.tasks WHERE id=?").get(id)) return reply.code(409).send({message:"历史样本只读"});
    if (!research.collection.getTask(id)) return reply.code(404).send({message:"样本不存在"});
    const raw = (request.body as {reason?:unknown} | null)?.reason;
    if (raw !== undefined && (typeof raw !== "string" || raw.length > 500)) return reply.code(400).send({message:"无效原因最长500字"});
    research.collection.invalidateSample(id,typeof raw === "string" && raw.trim() ? raw.trim() : "管理员手动标记无效",request.id);
    return reply.header("Cache-Control","no-store").send({committed:true,isValid:false});
  });
  routes.get("/api/admin/review/tasks/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const detail = getReviewDetail(research.collection, id);
    if (!detail) return reply.code(404).send({ message: "任务不存在" });
    return reply.header("Cache-Control", "no-store").send(detail);
  });
  routes.get("/api/admin/review/tasks/:id/context", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!/^[a-f0-9-]{36}$/i.test(id)) return reply.code(400).send({ message: "任务ID无效" });
    const rows = research.collection.mysql ? reviewEvidence(research.collection.db,id,["agent_context_archive","agent_context_chunk"]).map(r=>({kind:r.kind,sessionId:r.sessionId,data:r.data as any})) : research.collection.db.prepare(`SELECT r.kind,r.session_id,r.data_json FROM completed_sessions s
      CROSS JOIN records r ON r.task_id=s.task_id AND r.session_id=s.id
      WHERE s.task_id=? AND r.kind IN ('agent_context_archive','agent_context_chunk') ORDER BY r.occurred_at,r.id`)
      .all(id).map(row => ({ kind: row.kind, sessionId: row.session_id, data: JSON.parse(String(row.data_json)) }));
    const archive = rows.filter(row => row.kind === "agent_context_archive").at(-1);
    if (!archive) return reply.code(404).send({ message: "没有完整上下文归档" });
    const chunks = rows.filter(row => row.kind === "agent_context_chunk" && row.sessionId === archive.sessionId
      && row.data.runId === archive.data.runId && row.data.sha256 === archive.data.sha256)
      .sort((a, b) => Number(a.data.partIndex) - Number(b.data.partIndex));
    if (chunks.length !== archive.data.partCount || chunks.some((row, index) => row.data.partIndex !== index
      || row.data.partCount !== archive.data.partCount || typeof row.data.content !== "string")) return reply.code(409).send({ message: "上下文分片不完整" });
    const json = chunks.map(row => row.data.content).join("");
    if (Buffer.byteLength(json) > 128 * 1024 * 1024 || Buffer.byteLength(json) !== archive.data.byteCount
      || createHash("sha256").update(json).digest("hex") !== archive.data.sha256) return reply.code(409).send({ message: "上下文完整性校验失败" });
    return reply.header("Cache-Control", "no-store").header("Content-Disposition", `attachment; filename="context-${id}.json"`).type("application/json").send(json);
  });
  routes.get("/api/admin/review/tasks/:id/sessions/:sessionId/trajectory", { preHandler: requireAdmin }, async (request, reply) => {
    const { id, sessionId } = request.params as { id: string; sessionId: string };
    const trajectory = getReviewTrajectory(research.collection, id, sessionId, resolveProductTitle, deps.resolveCategoryName);
    if (!trajectory) return reply.code(404).send({ message: "任务中没有该会话" });
    return reply.header("Cache-Control", "no-store").send(trajectory);
  });
  routes.post("/api/events", async (request: TraceRequest, reply) => {
    const batch = normalizeTelemetryBatch(request.body);
    const events = batch.events
      .filter((event) => commercePage(String(event.route ?? "").split("?")[0])).slice(0, 100);
    const submittedCount = Array.isArray((request.body as { events?: unknown[] })?.events) ? (request.body as { events: unknown[] }).events.length : 0;
    const rejectedCount = Math.max(0, submittedCount - events.length);
    if (!events.length) return { committed: true, accepted: 0, duplicateCount: 0, rejectedCount };
    const session = await ensureCommerceSession(request, reply);
    const version = (request.body as Record<string, unknown>)?.dataVersion;
    const expectedSessionId = (request.body as Record<string, unknown>)?.expectedSessionId;
    if ((((request.body as Record<string, unknown>)?.dataVersion !== undefined || String((request.body as Record<string, unknown>)?.sdkVersion ?? "").startsWith("3.")) && !expectedSessionId)
      || (expectedSessionId !== undefined && expectedSessionId !== session.sessionId)) {
      return reply.code(409).send({ code: "collection_session_changed", message: "采集会话已变更，拒绝跨会话写入" });
    }
    if (session.collectionTaskId && deps.activeCollectionRevision?.(session) === null) return reply.code(409).send(paused);
    if (session.humanCapture && (request.body as Record<string, unknown>)?.captureTransport !== "human_page") {
      return reply.code(409).send({ code: "collection_paused", message: "本会话已选择页面采集，拒绝重复的插件上传" });
    }
    if (version !== undefined && version !== (session.dataVersion ?? DATA_VERSION)) return reply.code(409).send({ message: "数据版本与会话不一致" });
    if (!session.collectionTaskId) return { ignored: true, accepted: 0, duplicateCount: 0, rejectedCount: submittedCount };
    const receivedAt = now();
    const previousCount = session.trajectoryCount;
    const previousEndedAt = session.endedAt;
    try { return research.collection.transaction(() => {
      if (deps.activeCollectionRevision?.(session) === null) return reply.code(409).send(paused);
      const seen = research.collection.existingTelemetryEventIds(session.collectionTaskId!, session.sessionId, events.map(event => event.id).filter(Boolean));
      const uniqueEvents = events.filter(event => {
        // 旧客户端缺失事件 ID 时保留接收语义；有 ID 的重试按会话幂等。
        if (!event.id) return true;
        if (seen.has(event.id)) return false;
        seen.add(event.id); return true;
      });
      const duplicateCount = events.length - uniqueEvents.length;
      if (uniqueEvents.length && batch.pointerSampling?.documentId) deps.onDocumentActivity?.(session, batch.pointerSampling.documentId);
      if (!uniqueEvents.length) return { committed: true, accepted: 0, duplicateCount, rejectedCount };
      recordResearch(session, "telemetry_batch", {
        batchId: batch.batchId || randomUUID(), sessionId: session.sessionId, pageViewId: batch.pageViewId,
        batchSequence: batch.batchSequence, firstSequence: batch.firstSequence, lastSequence: batch.lastSequence,
        captureTransport: session.humanCapture ? "human_page" : "extension_or_legacy", dataVersion: session.dataVersion ?? DATA_VERSION, sentAt: batch.sentAt,
        serverReceivedAt: receivedAt, retryCount: batch.retryCount, droppedJson: JSON.stringify(batch.dropped),
        pointerSamplingJson: batch.pointerSampling ? JSON.stringify(batch.pointerSampling) : undefined,
        deliveryJson: batch.delivery ? JSON.stringify(batch.delivery) : undefined,
        submittedCount, acceptedCount: uniqueEvents.length, duplicateCount, rejectedCount,
      });
      for (const event of uniqueEvents) {
        const payload = event.payload ?? {};
        const target = typeof payload.target === "object" && payload.target ? payload.target as Record<string, unknown> : {};
        recordResearch(session, "trajectory", {
          eventId: String(event.id || randomUUID()), sessionId: session.sessionId,
          documentId: String(payload.documentId ?? batch.pointerSampling?.documentId ?? ""),
          pageViewId: String(event.pageViewId || (Number(session.dataVersion)>=10 ? "" : batch.pageViewId) || ""), sequence: Number(event.sequence ?? 0),
          eventType: String(event.eventType ?? "unknown"), clientTimestamp: String(event.clientTimestamp ?? ""),
          serverReceivedAt: receivedAt, route: String(event.route ?? ""),
          clientX: numberOrNull(payload.clientX), clientY: numberOrNull(payload.clientY),
          pageX: numberOrNull(payload.pageX), pageY: numberOrNull(payload.pageY),
          xRatio: numberOrNull(payload.xRatio), yRatio: numberOrNull(payload.yRatio),
          scrollX: numberOrNull(payload.scrollX), scrollY: numberOrNull(payload.scrollY),
          viewportWidth: numberOrNull(payload.viewportWidth), viewportHeight: numberOrNull(payload.viewportHeight),
          targetTrackId: String(target.trackId ?? ""), actionName: String(payload.actionName ?? ""),
          payloadJson: JSON.stringify(payload),
        });
      }
      session.trajectoryCount += uniqueEvents.length;
      session.endedAt = receivedAt;
      persistResearchSession(session);
      deps.finishHumanCollection?.(session);
      return { committed: true, accepted: uniqueEvents.length, duplicateCount, rejectedCount };
    }); } catch (error) {
      // SQLite 回滚时同步恢复内存，防止计数漂移。
      session.trajectoryCount = previousCount; session.endedAt = previousEndedAt;
      throw error;
    }
  });
  routes.post("/api/client-info", async (request: TraceRequest, reply) => {
    const snapshot = normalizeBrowserSnapshot(request.body);
    if (!snapshot) return reply.code(400).send({ message: "浏览器环境快照格式无效" });
    const session = await ensureCommerceSession(request, reply);
    const version = (request.body as Record<string, unknown>)?.dataVersion;
    const expectedSessionId = (request.body as Record<string, unknown>)?.expectedSessionId;
    if ((((request.body as Record<string, unknown>)?.dataVersion !== undefined || String((request.body as Record<string, unknown>)?.sdkVersion ?? "").startsWith("3.")) && !expectedSessionId)
      || (expectedSessionId !== undefined && expectedSessionId !== session.sessionId)) {
      return reply.code(409).send({ code: "collection_session_changed", message: "采集会话已变更，拒绝跨会话写入" });
    }
    if (session.collectionTaskId && deps.activeCollectionRevision?.(session) === null) return reply.code(409).send(paused);
    if (session.humanCapture && (request.body as Record<string, unknown>)?.captureTransport !== "human_page") {
      return reply.code(409).send({ code: "collection_paused", message: "本会话已选择页面采集，拒绝重复的插件上传" });
    }
    if (version !== undefined && version !== (session.dataVersion ?? DATA_VERSION)) return reply.code(409).send({ message: "数据版本与会话不一致" });
    if (!session.collectionTaskId) return { accepted: false };
    const receivedAt = now();
    return research.collection.transaction(() => {
      if (deps.activeCollectionRevision?.(session) === null) return reply.code(409).send(paused);
      recordResearch(session, "browser_snapshot", {
        ...snapshot, snapshotId: snapshot.snapshotId || randomUUID(), sessionId: session.sessionId,
        serverReceivedAt: receivedAt, dataVersion: session.dataVersion ?? DATA_VERSION,
      });
      session.endedAt = receivedAt;
      persistResearchSession(session);
      return { accepted: true };
    });
  });
}
