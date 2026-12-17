import { injectHumanCapture } from "../data-platform/backend/request-linkage";
import { activeCompletion } from "../contracts/collection-state";
import { controlLoginDocument } from "./control-login";
// 统一组合入口：仅在这里连接三个项目的端口，业务模块不互相加载实现。
import { surfaceRoutes, type Surface } from "./shared/surface";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { verify } from "@node-rs/argon2";
import type { StoredSession, StoredOrder, StoredPayment, StoredCart, TraceRequest } from "../contracts/runtime";
import type { TaskInstance } from "../contracts/task";
import { DATA_DIR, EXPORT_DIR, ensureDataDirectories, readJson, writeJson } from "./shared/storage";
import { FailureLimiter, WindowLimiter, safeDigestEqual, secretDigest } from "./shared/security";
import { sanitizeActorMetadata } from "./shared/actor-metadata";
import { openCollectionDatabase } from "./research-db";
import { seedSourceSubtypes, type SourceSubtypeDefinition } from "../task-platform/backend/collection-metadata";
import { registerTaskRoutes, type ApiKeyRecord } from "../task-platform/backend/routes";
import { issueTask, verifyTask, verifyBusinessTask, scenarioSummaries } from "./task-service";
import { registerCommerceRoutes } from "../commerce-platform/backend/routes";
import { getProductBySlug } from "../commerce-platform/backend/storefront";
import { categories } from "../commerce-platform/backend/catalog";
import { registerDataRoutes } from "../data-platform/backend/routes";
import { registerCollectionLifecycle, startCollection, completeCollection, resumeCollection, type LifecycleDependencies, type DocumentCompletion } from "../data-platform/backend/collection-lifecycle";
import { registerCollectionHooks } from "../data-platform/backend/hooks";

/** 创建既有商城或控制面实例；两个进程仍使用同一份组合代码。 */
export async function createApplication() {
  await ensureDataDirectories();
  const research = openCollectionDatabase(DATA_DIR);
  const researchSessions = new Map(research.collection.allSessions<StoredSession>().map((session) => [session.sessionId, session]));
  const businessSessions = new Map<string, StoredSession>();
  const orders = [
    ...(await readJson<StoredOrder[]>("orders.json", [])).filter((row) => !researchSessions.has(row.sessionId)),
    ...research.collection.businessRows<StoredOrder>("orders"),
  ];
  const payments = [
    ...(await readJson<StoredPayment[]>("payments.json", [])).filter((row) => !researchSessions.has(row.sessionId)),
    ...research.collection.businessRows<StoredPayment>("payments"),
  ];
  const carts = [
    ...(await readJson<StoredCart[]>("carts.json", [])).filter((row) => !researchSessions.has(row.sessionId)),
    ...research.collection.businessRows<StoredCart>("carts"),
  ];
  const apiKeys = await readJson<ApiKeyRecord[]>("api-keys.json", []);
  let sourceSubtypes = await readJson<SourceSubtypeDefinition[]>("source-subtypes.json", []);

  const cookieSecret = process.env.COOKIE_SECRET ?? "tracecart-development-cookie-secret-change-me";
  const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH ?? "";
  const configuredOrigin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, "");
  const failureLimiter = new FailureLimiter();
  const quotaLimiter = new WindowLimiter();
  const adminSessions = new Map<string, number>();

  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
      redact: {
        paths: ["req.headers.authorization", "req.headers.cookie", "res.headers.set-cookie", "password", "token", "apiKey", "nickname"],
        censor: "[REDACTED]",
      },
    },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
    genReqId: () => randomUUID(),
  });
  const surface: Surface = process.env.TRACECART_SURFACE === "control" ? "control" : "storefront";
  if (surface === "control" && (!configuredOrigin || !process.env.CONTROL_ORIGIN)) throw new Error("Control requires PUBLIC_ORIGIN and CONTROL_ORIGIN");
  const routes = surfaceRoutes(app, surface);
  app.addHook("onRequest", async request => {
    if (surface === "control" && (!research.collection.mysql || request.method !== "GET" || request.url.startsWith("/api/collection/"))) {
      researchSessions.clear();
      for (const session of research.collection.allSessions<StoredSession>()) researchSessions.set(session.sessionId, session);
    }
  });
  await app.register(cookie, { secret: cookieSecret, hook: "onRequest" });

  function now() { return new Date().toISOString() }
  function sessionCookieOptions(persistent = true) {
    return {
      path: "/",
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.COOKIE_SECURE === "true",
      ...(persistent ? { maxAge: 60 * 60 * 24 * 30 } : {}),
      signed: true,
    };
  }
  function adminCookieOptions() {
    return {
      path: "/",
      httpOnly: true,
      sameSite: "strict" as const,
      secure: process.env.COOKIE_SECURE === "true",
      maxAge: 60 * 60 * 8,
      signed: true,
    };
  }
  async function persistApiKeys() { await writeJson("api-keys.json", apiKeys) }
  async function persistSourceSubtypes() { await writeJson("source-subtypes.json", sourceSubtypes) }
  function isResearchSession(sessionId: string) { return Boolean(researchSessions.get(sessionId)?.collectionTaskId) }
  async function persistOrders(sessionId: string) {
    if (isResearchSession(sessionId)) research.collection.saveBusinessRows("orders", orders.filter((row) => row.sessionId === sessionId));
    else await writeJson("orders.json", orders.filter((row) => !isResearchSession(row.sessionId)));
  }
  async function persistPayments(sessionId: string) {
    if (isResearchSession(sessionId)) research.collection.saveBusinessRows("payments", payments.filter((row) => row.sessionId === sessionId));
    else await writeJson("payments.json", payments.filter((row) => !isResearchSession(row.sessionId)));
  }
  async function persistCarts(sessionId: string) {
    if (isResearchSession(sessionId)) research.collection.saveBusinessRows("carts", carts.filter((row) => row.sessionId === sessionId));
    else await writeJson("carts.json", carts.filter((row) => !isResearchSession(row.sessionId)));
  }

  async function seedApiKeys() {
    if (apiKeys.length) return;
    const createdAt = now();
    const seeds: Array<{ label: "script" | "ai"; digest: string }> = [
      { label: "script", digest: process.env.SCRIPT_API_KEY_DIGEST ?? "" },
      { label: "ai", digest: process.env.AGENT_API_KEY_DIGEST ?? "" },
    ];
    for (const seed of seeds) {
      if (/^[a-f0-9]{64}$/i.test(seed.digest)) {
        apiKeys.push({ id: `${seed.label}-initial`, label: seed.label, digest: seed.digest, createdAt });
      }
    }
    if (apiKeys.length) await persistApiKeys();
  }
  await seedApiKeys();

  async function seedCollectionMetadata() {
    const seeded = seedSourceSubtypes(sourceSubtypes, now());
    sourceSubtypes = seeded.sourceSubtypes;
    if (seeded.changed) await persistSourceSubtypes();
  }
  await seedCollectionMetadata();

  function readSignedCookie(request: FastifyRequest, name: string) {
    const value = request.cookies[name];
    if (!value) return undefined;
    const result = request.unsignCookie(value);
    return result.valid ? result.value : undefined;
  }
  function requestPath(request: FastifyRequest) { return request.url.split("?")[0] }
  function commercePage(pathname: string) {
    return pathname === "/" ||
      /^\/(search|product\/[^/]+|cart|checkout|favorites|compare|orders|order\/[^/]+|service|payment\/.*)$/.test(pathname);
  }
  function commerceApi(pathname: string) {
    return pathname === "/api/session" || pathname.startsWith("/api/store/") || pathname === "/api/orders" ||
      pathname.startsWith("/api/orders/") || pathname === "/api/payments" || pathname.startsWith("/api/payments/");
  }
  function collectableRequest(pathname: string) {
    // 上报自身只保留独立遥测审计，不混入商城业务请求研究数据。
    return commercePage(pathname) || commerceApi(pathname);
  }
  function findCommerceSession(sessionId: string | undefined) {
    if (!sessionId) return undefined;
    return researchSessions.get(sessionId)
      ?? businessSessions.get(sessionId);
  }

  function taskForSession(session: StoredSession): TaskInstance | null {
    return Boolean(session.collectionTaskId) ? research.collection.getTaskForSession(session.sessionId) : null;
  }

  const activeCollectionRevision = (session: StoredSession) => research.collection.activeCollectionRevision(session.sessionId);
  const isCollectionActive = (session: StoredSession) => activeCollectionRevision(session) !== null;

  function recordResearch(session: StoredSession, kind: string, data: Record<string, unknown>) {
    if (!session.collectionTaskId) return null;
    const activeOnly = kind !== "agent_context_review" && kind !== "agent_context_manual_review";
    return research.collection.record(session.collectionTaskId, session.sessionId, kind, data, now(), activeOnly);
  }

  function persistResearchSession(session: StoredSession) {
    if (Boolean(session.collectionTaskId)) research.collection.upsertSession(session);
  }

  async function ensureCommerceSession(request: TraceRequest, reply: FastifyReply) {
    const signedId = readSignedCookie(request, "tc_session");
    let session = findCommerceSession(request.traceSessionId ?? signedId);
    if (!session) {
      session = {
        sessionId: signedId && /^[0-9a-f-]{36}$/i.test(signedId) ? signedId : randomUUID(),
        label: null,
        collectionTaskId: null,
        collectionLinkId: null,
        participantId: null,
        nickname: null,
        captureMode: "unlabeled",
        startedAt: now(),
        endedAt: now(),
        sourceIp: secretDigest(request.ip, cookieSecret),
        userAgent: String(request.headers["user-agent"] ?? ""),
        requestCount: 0,
        trajectoryCount: 0,
      };
      businessSessions.set(session.sessionId, session);
      reply.setCookie("tc_session", session.sessionId, sessionCookieOptions());
    }
    session.endedAt = now();
    request.traceSessionId = session.sessionId;
    return session;
  }
  function publicOrigin(request: FastifyRequest) {
    if (configuredOrigin) return configuredOrigin;
    const protocol = String(request.headers["x-forwarded-proto"] ?? request.protocol).split(",")[0];
    const host = String(request.headers["x-forwarded-host"] ?? request.headers.host ?? request.hostname).split(",")[0];
    return `${protocol}://${host}`;
  }
  function retry(reply: FastifyReply, seconds: number) {
    reply.header("Retry-After", String(seconds));
    const wait = seconds >= 60 ? `${Math.ceil(seconds / 60)} 分钟` : `${seconds} 秒`;
    return reply.code(429).send({ message: `请求过于频繁，请在 ${wait}后重试` });
  }
  async function passwordMatches(hash: string, password: unknown) {
    if (!hash || typeof password !== "string" || password.length > 256) return false;
    try { return await verify(hash, password) } catch { return false }
  }
  function currentAdmin(request: FastifyRequest) {
    const sessionId = readSignedCookie(request, "tc_admin");
    if (!sessionId) return false;
    const expiresAt = adminSessions.get(sessionId);
    if (!expiresAt || expiresAt <= Date.now()) { adminSessions.delete(sessionId); return false }
    return true;
  }
  async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
    if (!currentAdmin(request)) return reply.code(401).send({ message: "需要管理员验证" });
  }
  function bearerToken(request: FastifyRequest) {
    return /^Bearer\s+([^\s]+)$/i.exec(String(request.headers.authorization ?? ""))?.[1];
  }
  function authenticateApiKey(request: FastifyRequest) {
    const token = bearerToken(request);
    if (!token || token.length > 160) return undefined;
    const digest = secretDigest(token, cookieSecret);
    return apiKeys.find((key) => !key.revokedAt && safeDigestEqual(key.digest, digest));
  }

  const lifecycle: LifecycleDependencies = {
    store: research.collection, sessions: researchSessions, record: recordResearch, now, isCollectionActive,
    businessVerdict: verifyBusinessTask, finalVerdict: verifyTask,
    authorize(request, task) {
      const key = authenticateApiKey(request);
      return Boolean(key && key.label === task.label && (!key.allowedSourceSubtypes?.length || key.allowedSourceSubtypes.includes(task.sourceSubtype)));
    },
  };
  function finishHumanCollection(session: StoredSession) {
    if (session.sourceSubtype !== "human.manual" || !session.collectionTaskId) return;
    const task = research.collection.getTask(session.collectionTaskId);
    const rows = research.collection.records(session.collectionTaskId);
    // 结束是采集生命周期事实，不依赖任务成功；未完成任务也必须正常记录关闭。
    if (!task) return;
    const manifests = new Map<string, DocumentCompletion>();
    for (const row of rows) if (row.sessionId === session.sessionId && row.kind === "trajectory" && row.data.eventType === "document_end") {
      try { const payload = JSON.parse(String(row.data.payloadJson));
        manifests.set(String(row.data.documentId), { documentId: String(row.data.documentId), finalSequence: Number(payload.finalSequence), eventCount: Number(payload.eventCount) });
      } catch { /* 缺失或不完整的关闭标识不能补造完成。 */ }
    }
    try { completeCollection(lifecycle, session, [...manifests.values()], "browser_pagehide_received");
      research.collection.saveVerdict(verifyTask(task,research.collection.records(task.id))); }
    catch { /* 关闭报文不全时保留未完成，不能把beacon排队当入库。 */ }
  }
  // 采集钩子挂在同一进程，沿用原请求与响应时序，不新增任何网络转发。
  registerCollectionHooks(app, {
    findCommerceSession, recordResearch, persistResearchSession, collectableRequest, now,
    hashIp: (ip) => secretDigest(ip, cookieSecret),
    trustEdgeProtocol: process.env.TRACECART_TRUST_EDGE_PROTOCOL === "true",
    isHumanCollectionClosed: (session) => session.sourceSubtype === "human.manual" && !!session.collectionTaskId && !!activeCompletion(research.collection.lifecycleRecords(session.collectionTaskId).filter(row=>row.sessionId===session.sessionId)),
    isCollectionActive,
    transaction: (write) => research.collection.transaction(write),
    onBusinessHome: (session) => { startCollection(lifecycle, session); },
  });
  app.addHook("onRequest", async (request: TraceRequest, reply) => {
    const pathname = requestPath(request);
    const accept = String(request.headers.accept ?? "");
    if ((request.method === "GET" && accept.includes("text/html") && commercePage(pathname)) || commerceApi(pathname)) {
      await ensureCommerceSession(request, reply);
    }
  });
  routes.get("/api/health", async (_request, reply) => {
    const { version, revision } = research.collection.collectionVersion();
    return reply.header("Cache-Control", "no-store").send({ status: "ok", dataVersion: version, collectionRevision: revision });
  });
  routes.get("/api/admin/data-version", { preHandler: requireAdmin }, async (_request, reply) =>
    reply.header("Cache-Control", "no-store").send(research.collection.collectionVersion()));
  routes.post("/api/admin/data-version", { preHandler: requireAdmin }, async (request, reply) => {
    const { revision, step } = (request.body ?? {}) as { revision?: number; step?: number };
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || (step !== 1 && step !== -1)) {
      return reply.code(400).send({ message: "采集版本操作无效" });
    }
    const version = research.collection.switchCollectionVersion(revision, step);
    if (!version) return reply.code(409).send({ message: "无法切换到目标版本，请查看当前版本后重试。" });
    return reply.header("Cache-Control", "no-store").send(version);
  });
  routes.post("/api/admin/login", async (request, reply) => {
    const body = request.body as { password?: string };
    if (!(await passwordMatches(adminPasswordHash, body?.password))) {
      return reply.code(401).send({ message: "凭据无效" });
    }
    const sessionId = randomBytes(32).toString("base64url");
    adminSessions.set(sessionId, Date.now() + 8 * 60 * 60_000);
    reply.setCookie("tc_admin", sessionId, adminCookieOptions());
    return { authenticated: true };
  });
  routes.get("/api/admin/session", async (request, reply) => {
    if (!currentAdmin(request)) return reply.code(401).send({ authenticated: false });
    return { authenticated: true };
  });
  routes.post("/api/admin/logout", { preHandler: requireAdmin }, async (request, reply) => {
    const sessionId = readSignedCookie(request, "tc_admin");
    if (sessionId) adminSessions.delete(sessionId);
    reply.clearCookie("tc_admin", adminCookieOptions());
    return { authenticated: false };
  });


  registerTaskRoutes(routes, {
    research, researchSessions, apiKeys, sourceSubtypes, persistApiKeys, persistSourceSubtypes,
    issueTask, verifyTask, authenticateApiKey, requireAdmin, failureLimiter, quotaLimiter,
    cookieSecret, secretDigest, publicOrigin, controlOrigin: process.env.CONTROL_ORIGIN,
    sessionCookieOptions, retry, now, ensureCommerceSession, taskForSession, sanitizeActorMetadata,
  });
  routes.post("/api/human-capture/enable", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    if (session.sourceSubtype !== "human.manual" || !session.collectionTaskId) return reply.code(404).send();
    if ((request.body as { accepted?: boolean })?.accepted !== true) return reply.code(400).send({ message: "请先同意本次采集" });
    const taskId = session.collectionTaskId;
    return research.collection.transaction(() => {
      if (!isCollectionActive(session)) return reply.code(409).send({ message: "采集版本已切换，请领取新任务" });
      if (research.collection.records(taskId).some(row => row.sessionId === session.sessionId && row.kind === "collection_started")) return reply.code(409).send({ message: "任务已开始，不能中途更换采集方式" });
      session.humanCapture = true;
      persistResearchSession(session);
      recordResearch(session, "human_capture_consent", { transport: "human_page", acceptedAt: now(), dataVersion: session.dataVersion });
      return reply.header("Cache-Control", "no-store").send({ enabled: true, sessionId: session.sessionId });
    });
  });
  routes.get("/api/human-capture/status", async (request, reply) => {
    const session = findCommerceSession(readSignedCookie(request, "tc_session"));
    if (session?.sourceSubtype !== "human.manual" || !session.collectionTaskId) return reply.code(404).send();
    const rows = research.collection.records(session.collectionTaskId).filter(row => row.sessionId === session.sessionId);
    const complete = activeCompletion(rows);
    return reply.header("Cache-Control", "no-store").send({ enabled: Boolean(session.humanCapture), confirmed: Boolean(complete), trajectoryCount: session.trajectoryCount });
  });
  routes.get("/api/human-capture/module.js", async (request, reply) => {
    const session = findCommerceSession(readSignedCookie(request, "tc_session"));
    if (session?.sourceSubtype !== "human.manual" || !session.humanCapture || !isCollectionActive(session)) return reply.code(404).send();
    const source = await readFile(path.join(process.cwd(), "dist", "human-capture.js"), "utf8");
    return reply.header("Cache-Control", "no-store").type("application/javascript").send(`const humanSessionId=${JSON.stringify(session.sessionId)}; const humanDataVersion=${JSON.stringify(session.dataVersion)};
` + source);
  });
  // 只给明确授权的人类会话注入独立采集模块；不加入商城公共bundle。
  app.addHook("onSend", async (request, reply, payload) => {
    if (surface !== "storefront" || typeof payload !== "string" || !String(reply.getHeader("content-type")).includes("text/html")) return payload;
    const session = findCommerceSession(readSignedCookie(request, "tc_session"));
    if (session?.sourceSubtype !== "human.manual" || !session.humanCapture || !isCollectionActive(session)) return payload;
    reply.header("Cache-Control", "no-store");
    return injectHumanCapture(payload);
  });
  registerCollectionLifecycle(routes, lifecycle);
  registerDataRoutes(routes, {
    research, researchSessions, requireAdmin, ensureCommerceSession, recordResearch,
    persistResearchSession, commercePage, now, finishHumanCollection, activeCollectionRevision,
    onDocumentActivity: (session, documentId) => resumeCollection(lifecycle, session, documentId), exportDirectory: EXPORT_DIR, scenarioSummaries,
    resolveProductTitle: (slug) => getProductBySlug(slug)?.title,
    resolveCategoryName: (slug) => categories.find((category) => category.slug === slug)?.name,
  });
  registerCommerceRoutes(routes, {
    now, carts, orders, payments, ensureCommerceSession, findCommerceSession,
    // 只把商城执行任务所需字段传出去，不传来源真值和模型信息。
    taskForSession: (session) => {
      const task = taskForSession(session);
      return task ? { id: task.id, scenarioId: task.scenarioId, recoveryFault: task.recoveryFault,
        targetProductId: task.targetProductId, targetQuantity: task.targetQuantity,
        categoryId: task.categoryId, coupons: task.coupons } : null;
    },
    hasOrderFailure: (taskId, code) => research.collection.records(taskId)
      .some((row) => row.kind === "order_failed" && (code === undefined || row.data.code === code)),
    recordResearch, persistCarts, persistOrders, persistPayments,
  });
  const clientRoot = path.resolve(surface === "control"
    ? process.env.TRACECART_CONTROL_CLIENT_DIR ?? path.join(process.cwd(), "dist", "control")
    : process.env.TRACECART_CLIENT_DIR ?? path.join(process.cwd(), "dist", "client"));
  const clientIndex = await readFile(path.join(clientRoot, "index.html"), "utf8");
  // API 沿用各自认证；匿名管理入口独立渲染，管理 bundle 及静态资源不得匿名下载。
  app.addHook("onRequest", async (request, reply) => {
    const pathname = requestPath(request);
    if (surface !== "control" || pathname.startsWith("/api/") || currentAdmin(request)) return;
    reply.header("Cache-Control", "no-store");
    if (["/", "/admin", "/tasks", "/index.html"].includes(pathname) && ["GET", "HEAD"].includes(request.method)) {
      return reply.type("text/html").send(controlLoginDocument);
    }
    return reply.code(401).send({ message: "需要管理员验证" });
  });
  await app.register(fastifyStatic, { root: clientRoot, prefix: "/", wildcard: false, index: false });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) return reply.code(404).send({ message: "API 路由不存在" });
    const pathname = requestPath(request);
    if (pathname.endsWith(".map") || (surface === "storefront" && ["/admin", "/human", "/collector", "/lab/scenarios"].includes(pathname))) return reply.code(404).send();
    if (surface === "control" && !["/", "/admin", "/tasks"].includes(pathname)) return reply.code(404).send();
    return reply.header("Cache-Control", "no-store").type("text/html").send(clientIndex);
  });

  // 生命周期由宿主统一管理，关闭测试或服务时释放数据库句柄。
  app.addHook("onClose", async () => research.collection.close());
  return { app, clientRoot };
}
