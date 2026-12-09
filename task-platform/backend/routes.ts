import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import { MAX_TASK_TICKET_COUNT, type TaskInstance, type RecoveryFault, type TaskTicket } from "../../contracts/task";
import { isScenarioId, publicTask, taskGoal, TaskInputError, type createTaskDefinitions } from "./scenarios";
import {
  normalizeDisplayName, normalizeIdentifier, resolveSourceSubtype,
  validateSubtypeIdentity, type SourceSubtypeDefinition,
} from "./collection-metadata";

/** 可信调用方的权限信息只在后端参与签发和校验。 */
export interface ApiKeyRecord {
  id: string;
  label: "script" | "ai";
  digest: string;
  createdAt: string;
  revokedAt?: string;
  allowedSourceSubtypes?: string[];
}

/** 任务平台只依赖此存储契约，不接触 SQLite 连接或其他平台实现。 */
export interface TaskRepositoryPort {
  transaction<T>(write: () => T): T;
  issueBatch(entries: readonly { task: TaskInstance; tokenDigest: string }[], expiresAt: string): unknown;
  taskForTicketDigest(tokenDigest: string): TaskInstance | null;
  claim(tokenDigest: string, session: StoredSession): TaskInstance | null;
  getTask(id: string): TaskInstance | null;
  listTasks(batchId?: string): TaskInstance[];
  records(taskId: string): ResearchRecord[];
  getVerdict(taskId: string): TaskVerdict | null;
  saveVerdict(verdict: TaskVerdict): void;
}

export interface TaskRouteDependencies {
  research: { collection: TaskRepositoryPort };
  researchSessions: Pick<Map<string, StoredSession>, "set">;
  apiKeys: ApiKeyRecord[];
  sourceSubtypes: SourceSubtypeDefinition[];
  persistApiKeys(): Promise<void>;
  persistSourceSubtypes(): Promise<void>;
  issueTask: ReturnType<typeof createTaskDefinitions>["issueTask"];
  verifyTask(task: TaskInstance, records: ResearchRecord[]): TaskVerdict;
  authenticateApiKey(request: FastifyRequest): ApiKeyRecord | undefined;
  requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  failureLimiter: {
    check(key: string): number;
    fail(key: string, limit: number, windowMs: number, lockMs: number): number;
    success(key: string): void;
  };
  quotaLimiter: { take(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfter: number } };
  cookieSecret: string;
  secretDigest(secret: string, pepper: string): string;
  publicOrigin(request: FastifyRequest): string;
  controlOrigin?: string;
  sessionCookieOptions(persistent?: boolean): Parameters<FastifyReply["setCookie"]>[2];
  retry(reply: FastifyReply, seconds: number): unknown;
  now(): string;
  ensureCommerceSession(request: TraceRequest, reply: FastifyReply): Promise<StoredSession>;
  taskForSession(session: StoredSession): TaskInstance | null;
  sanitizeActorMetadata(input: unknown):
    | { ok: true; value?: Record<string, string | number | boolean> | null }
    | { ok: false; message: string };
}

/** 复用既有同进程依赖和路由地址，不增加平台之间的网络调用。 */
export function registerTaskRoutes(routes: FastifyInstance, deps: TaskRouteDependencies) {
  const {
    research, researchSessions, apiKeys, sourceSubtypes, persistApiKeys,
    persistSourceSubtypes, issueTask, verifyTask, authenticateApiKey, requireAdmin,
    failureLimiter, quotaLimiter, cookieSecret, secretDigest, publicOrigin,
    sessionCookieOptions, retry, now, ensureCommerceSession, taskForSession,
    sanitizeActorMetadata,
  } = deps;
  function issueResearchTickets(request: FastifyRequest, tasks: TaskInstance[]): TaskTicket[] {
    const origin = publicOrigin(request);
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const entries = tasks.map(task => {
      const token = randomBytes(32).toString("base64url");
      const ticket = { taskInstanceId: task.id, expiresAt, url: `${origin}/c#${token}`, task: publicTask(task), goal: taskGoal(task) };
      return { task, tokenDigest: secretDigest(token, cookieSecret), ticket };
    });
    research.collection.issueBatch(entries, expiresAt);
    return entries.map(({ ticket }) => ticket);
  }

  function apiGuide(label: "script" | "ai", request: FastifyRequest) {
    return {
      service: "TraceCart task access", credentialScope: label,
      endpoints: {
        describe: { method: "GET", url: `${deps.controlOrigin ?? publicOrigin(request)}/api/collect` },
        createLink: { method: "POST", url: `${deps.controlOrigin ?? publicOrigin(request)}/api/collect` },
        claim: { method: "POST", url: `${publicOrigin(request)}/api/claim` },
      },
      authorization: "Authorization: Bearer <API_KEY>",
      createLinkBody: {
        fields: {
          sourceSubtype: "required registered subtype",
          scenarioId: "compare | purchase | coupon | recovery_network | recovery_stock",
          targetProductId: "optional preassigned product ID for purchase/coupon/recovery",
          targetQuantity: "optional positive purchase quantity; other purchase scenarios require 1",
          batchId: "required experiment batch identifier",
          recoveryFault: "optional network_error | out_of_stock for recovery",
          runnerId: "optional runner release or git revision",
          actorMetadata: "optional framework, model, script engine and runtime version fields",
        },
        forbiddenFields: ["label"],
      },
      availableSourceSubtypes: sourceSubtypes.filter((item) => item.label === label && item.enabled)
        .map(({ id, displayName }) => ({ id, displayName })),
      linkPolicy: { singleUse: true, expiresInMinutes: 30, labelDeterminedByApiKey: true },
      browserFlow: ["可信调度器持 API Key 调用 POST /api/collect。", "只将一次性链接和中性任务文字交给执行者。", "/c 领取页面仅向人类显示任务，其他来源显示中性商城入口。"],
      httpClientFlow: [
        "Parse the token from the returned URL fragment locally.",
        "POST JSON { token } to /api/claim with a cookie jar.",
        "Preserve the returned tc_session cookie for storefront requests.",
      ],
    };
  }

  function rejectApiKey(request: FastifyRequest, reply: FastifyReply) {
    const limitKey = `api:${request.ip}`;
    const locked = failureLimiter.check(limitKey);
    if (locked) return retry(reply, locked);
    const retryAfter = failureLimiter.fail(limitKey, 10, 10 * 60_000, 10 * 60_000);
    if (retryAfter) return retry(reply, retryAfter);
    return reply.code(401).send({ message: "凭据无效" });
  }

  routes.get("/api/admin/access", { preHandler: requireAdmin }, async (request) => ({
    keys: apiKeys.map(({ digest: _digest, ...key }) => ({ ...key, status: key.revokedAt ? "revoked" : "active" })),
    sourceSubtypes: sourceSubtypes.slice().sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    guide: { script: apiGuide("script", request), ai: apiGuide("ai", request) },
  }));
  routes.post("/api/admin/source-subtypes", { preHandler: requireAdmin }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const identity = validateSubtypeIdentity(body.id, body.label);
    if (!identity.ok) return reply.code(400).send({ message: identity.message });
    const displayName = normalizeDisplayName(body.displayName);
    if (!displayName) return reply.code(400).send({ message: "显示名称不能为空且最多 80 个字符" });
    if (sourceSubtypes.some((item) => item.id === identity.id)) {
      return reply.code(409).send({ message: "sourceSubtype 已存在；可修改显示名或启停状态" });
    }
    const timestamp = now();
    const definition: SourceSubtypeDefinition = {
      id: identity.id, label: identity.label, displayName, enabled: true,
      createdAt: timestamp, updatedAt: timestamp,
    };
    sourceSubtypes.push(definition);
    await persistSourceSubtypes();
    return reply.code(201).send(definition);
  });

  routes.patch("/api/admin/source-subtypes/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const definition = sourceSubtypes.find((item) => item.id === id);
    if (!definition) return reply.code(404).send({ message: "sourceSubtype 不存在" });
    const body = (request.body ?? {}) as Record<string, unknown>;
    if ("label" in body || "id" in body) {
      return reply.code(400).send({ message: "子类型 ID 和大类型不可修改；请新增子类型并停用旧项" });
    }
    if ("displayName" in body) {
      const displayName = normalizeDisplayName(body.displayName);
      if (!displayName) return reply.code(400).send({ message: "显示名称不能为空且最多 80 个字符" });
      definition.displayName = displayName;
    }
    if ("enabled" in body) {
      if (typeof body.enabled !== "boolean") return reply.code(400).send({ message: "enabled 必须是布尔值" });
      definition.enabled = body.enabled;
    }
    definition.updatedAt = now();
    await persistSourceSubtypes();
    return definition;
  });

  routes.post("/api/admin/keys/:label/rotate", { preHandler: requireAdmin }, async (request, reply) => {
    const { label } = request.params as { label: string };
    if (label !== "script" && label !== "ai") return reply.code(400).send({ message: "密钥类型无效" });
    const createdAt = now();
    for (const key of apiKeys) if (key.label === label && !key.revokedAt) key.revokedAt = createdAt;
    const prefix = label === "ai" ? "tc_agent_" : "tc_script_";
    const rawKey = prefix + randomBytes(32).toString("base64url");
    const record: ApiKeyRecord = {
      id: `${label}-${randomUUID()}`, label, digest: secretDigest(rawKey, cookieSecret), createdAt,
    };
    apiKeys.push(record);
    await persistApiKeys();
    return { keyId: record.id, label, apiKey: rawKey, displayedOnce: true };
  });

  routes.get("/api/collect", async (request, reply) => {
    const key = authenticateApiKey(request);
    if (!key) return rejectApiKey(request, reply);
    failureLimiter.success(`api:${request.ip}`);
    return apiGuide(key.label, request);
  });

  routes.post("/api/collect", async (request, reply) => {
    const key = authenticateApiKey(request);
    if (!key) return rejectApiKey(request, reply);
    failureLimiter.success(`api:${request.ip}`);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if ("label" in body) return reply.code(400).send({ message: "label 由 API Key 权限决定，不能在请求中指定" });
    const resolvedSubtype = resolveSourceSubtype(sourceSubtypes, key.label, body.sourceSubtype);
    if (!resolvedSubtype.ok) return reply.code(400).send({ message: resolvedSubtype.message });
    // 存量未细分来源只供数据解释，不能签发新的采集任务。
    if (resolvedSubtype.definition.id.endsWith(".legacy_unspecified")) {
      return reply.code(400).send({ message: "采集任务须指定明确来源子类型" });
    }
    if (key.allowedSourceSubtypes?.length && !key.allowedSourceSubtypes.includes(resolvedSubtype.definition.id)) {
      return reply.code(403).send({ message: "当前 API Key 无权使用该 sourceSubtype" });
    }
    if (!isScenarioId(body.scenarioId)) return reply.code(400).send({ message: "请选择已登记的任务类型" });
    const batchId = normalizeIdentifier(body.batchId);
    if (!batchId) return reply.code(400).send({ message: "batchId 格式无效" });
    const recoveryFault = body.recoveryFault;
    if (recoveryFault !== undefined && recoveryFault !== "network_error" && recoveryFault !== "out_of_stock") {
      return reply.code(400).send({ message: "故障类型无效" });
    }
    const runnerId = (body.runnerId ?? body.runnerVersion) == null ? null : String(body.runnerId ?? body.runnerVersion);
    if (runnerId !== null && !/^[A-Za-z0-9._-]{1,80}$/.test(runnerId)) {
      return reply.code(400).send({ message: "runnerId 格式无效" });
    }
    const metadata = sanitizeActorMetadata(body.actorMetadata);
    if (!metadata.ok) return reply.code(400).send({ message: metadata.message });
    const minute = quotaLimiter.take(`mint-minute:${key.id}`, 12, 60_000);
    if (!minute.allowed) return retry(reply, minute.retryAfter);
    const day = quotaLimiter.take(`mint-day:${key.id}`, 500, 24 * 60 * 60_000);
    if (!day.allowed) return retry(reply, day.retryAfter);
    if ("categoryId" in body) return reply.code(400).send({ message: "商品大类由任务随机分配或指定商品确定，不能外部覆盖" });
    try {
      const task = issueTask({
        label: key.label, sourceSubtype: resolvedSubtype.definition.id,
        scenarioId: body.scenarioId, batchId, 
        recoveryFault: recoveryFault as RecoveryFault | undefined,
        runnerId, actorMetadata: metadata.value ?? null,
        targetProductId: body.targetProductId as string | undefined,
        targetQuantity: body.targetQuantity as number | undefined,
      });
      return reply.code(201).send(issueResearchTickets(request, [task])[0]);
    } catch (error) {
      if (error instanceof TaskInputError) return reply.code(400).send({ message: error.message });
      throw error;
    }
  });

  routes.post("/api/verify", async (request, reply) => {
    const key = authenticateApiKey(request);
    if (!key) return rejectApiKey(request, reply);
    failureLimiter.success(`api:${request.ip}`);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const id = String(body.taskId ?? "");
    if (!/^[a-f0-9-]{36}$/i.test(id)) return reply.code(400).send({ message: "taskId 格式无效" });
    const task = research.collection.getTask(id);
    if (!task) return reply.code(404).send({ message: "任务不存在" });
    if (task.label !== key.label) {
      return reply.code(403).send({ message: "当前 API Key 无权校验其他来源的任务" });
    }
    const {records,verdict} = research.collection.transaction(() => {
      const records=research.collection.records(id);const verdict=verifyTask(task,records);research.collection.saveVerdict(verdict);return {records,verdict};
    });
    const evidenceCounts: Record<string, number> = {};
    for (const record of records) evidenceCounts[record.kind] = (evidenceCounts[record.kind] ?? 0) + 1;
    return { taskId: task.id, status: verdict.status, qualityPassed: verdict.qualityPassed,
      checks: verdict.checks, qualityChecks: verdict.qualityChecks, evidenceCounts, reasons: verdict.reasons };
  });

  routes.post("/api/admin/task-tickets", { preHandler: requireAdmin }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const label = body.label;
    if (label !== "human" && label !== "script" && label !== "ai") {
      return reply.code(400).send({ message: "来源大类无效" });
    }
    const subtype = resolveSourceSubtype(sourceSubtypes, label, body.sourceSubtype);
    if (!subtype.ok || subtype.definition.id.endsWith(".legacy_unspecified")) {
      return reply.code(400).send({ message: "必须指定有效的明确来源子类型" });
    }
    const scenarioId = body.scenarioId;
    if (!isScenarioId(scenarioId)) return reply.code(400).send({ message: "剧本无效" });
    const isBatch = body.count !== undefined;
    const count = isBatch ? body.count : 1;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_TASK_TICKET_COUNT) {
      return reply.code(400).send({ message: `签发数量必须是 1 至 ${MAX_TASK_TICKET_COUNT} 的整数` });
    }
    const batchId = normalizeIdentifier(body.batchId);
    if (!batchId) return reply.code(400).send({ message: "batchId 格式无效" });
    const subjectId = label === "human" ? "human" : normalizeIdentifier(body.subjectId);
    if (body.recoveryFault !== undefined && body.recoveryFault !== "network_error" && body.recoveryFault !== "out_of_stock") {
      return reply.code(400).send({ message: "故障类型无效" });
    }
    const runnerId = (body.runnerId ?? body.runnerVersion) == null ? null : String(body.runnerId ?? body.runnerVersion);
    if (runnerId !== null && !/^[A-Za-z0-9._-]{1,80}$/.test(runnerId)) {
      return reply.code(400).send({ message: "runnerId 格式无效" });
    }
    const metadata = sanitizeActorMetadata(body.actorMetadata);
    if (!metadata.ok) return reply.code(400).send({ message: metadata.message });
    if ("categoryId" in body) return reply.code(400).send({ message: "商品大类由任务随机分配或指定商品确定，不能外部覆盖" });
    try {
      const tasks = Array.from({ length: count }, () => issueTask({
        label, sourceSubtype: subtype.definition.id, scenarioId,
        batchId, subjectId, recoveryFault: body.recoveryFault as RecoveryFault | undefined,
        runnerId, actorMetadata: metadata.value ?? null,
        targetProductId: body.targetProductId as string | undefined,
        targetQuantity: body.targetQuantity as number | undefined,
      }));
      const tickets = issueResearchTickets(request, tasks);
      return reply.code(201).send(isBatch ? { tickets } : tickets[0]);
    } catch (error) {
      if (error instanceof TaskInputError) return reply.code(400).send({ message: error.message });
      throw error;
    }
  });

  routes.post("/api/claim", async (request: TraceRequest, reply) => {
    const limitKey = `claim:${request.ip}`;
    const locked = failureLimiter.check(limitKey);
    if (locked) return retry(reply, locked);
    const token = String((request.body as { token?: string })?.token ?? "");
    const digest = token.length >= 40 && token.length <= 160 ? secretDigest(token, cookieSecret) : "";
    const task = digest ? research.collection.taskForTicketDigest(digest) : null;
    if (!task) {
      const retryAfter = failureLimiter.fail(limitKey, 20, 10 * 60_000, 10 * 60_000);
      if (retryAfter) return retry(reply, retryAfter);
      return reply.code(410).send({ message: "链接无效、已使用或已过期" });
    }
    const session: StoredSession = {
      sessionId: randomUUID(), label: task.label, collectionTaskId: task.id, collectionLinkId: task.id,
      participantId: task.subjectId, captureMode: "labeled",
      sourceSubtype: task.sourceSubtype,
      taskType: task.scenarioId === "compare" ? "compare" : "purchase",
      scenarioId: task.scenarioId,
      experimentId: task.batchId,
      runnerId: task.runnerId, actorMetadata: task.actorMetadata ?? undefined,
      taskVersion: task.taskVersion, siteBuild: task.siteBuild,
      catalogHash: task.catalogHash,
      startedAt: now(), endedAt: now(), sourceIp: secretDigest(request.ip, cookieSecret),
      userAgent: String(request.headers["user-agent"] ?? ""), requestCount: 0, trajectoryCount: 0,
    };
    const claimed = research.collection.claim(digest, session);
    if (!claimed) return reply.code(410).send({ message: "链接无效、已使用或已过期" });
    researchSessions.set(session.sessionId, session);
    failureLimiter.success(limitKey);
    reply.setCookie("tc_session", session.sessionId, sessionCookieOptions(false));
    // 领取方只接收导航结果，来源真值和任务正文留在可信后端。
    return { claimed: true, redirectTo: session.sourceSubtype === "human.manual" ? "/task" : "/" };
  });

  routes.get("/api/task", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const task = taskForSession(session);
    if (!task) return reply.code(404).send({ message: "当前没有分配任务" });
    // 人类通过页面读取任务；机器执行者从可信签发结果取得任务，不显示任务导航。
    if (session.sourceSubtype !== "human.manual") {
      return reply.code(404).send({ message: "当前没有分配任务" });
    }
    return publicTask(task);
  });

  routes.get("/api/admin/tasks", { preHandler: requireAdmin }, async (request) => {
    const { batchId } = request.query as { batchId?: string };
    return research.collection.listTasks(batchId).map((task) => ({
      id: task.id, batchId: task.batchId, label: task.label, sourceSubtype: task.sourceSubtype,
      scenarioId: task.scenarioId,  issuedAt: task.issuedAt,
      taskVersion: task.taskVersion ?? null,
      verdict: research.collection.getVerdict(task.id),
    }));
  });

  routes.post("/api/admin/tasks/:id/verify", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const task = research.collection.getTask(id);
    if (!task) return reply.code(404).send({ message: "任务不存在" });
    const verdict = research.collection.transaction(() => { const result=verifyTask(task,research.collection.records(id));research.collection.saveVerdict(result);return result; });
    return verdict;
  });
}
