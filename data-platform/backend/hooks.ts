import { sanitizedRequestParameters } from "./request-parameters";
import { readRequestPageLinkage, seedDocumentPage } from "./request-linkage";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";

export interface CollectionHooksDependencies {
  findCommerceSession(sessionId: string | undefined): StoredSession | undefined;
  recordResearch(session: StoredSession, kind: string, data: Record<string, unknown>): unknown;
  persistResearchSession(session: StoredSession): void;
  collectableRequest(pathname: string): boolean;
  now(): string;
  hashIp(ip: string): string;
  trustEdgeProtocol?: boolean;
  isHumanCollectionClosed?(session: StoredSession): boolean;
  isCollectionActive?(session: StoredSession): boolean;
  transaction?(write: () => void): void;
  onBusinessHome?(session: StoredSession): void;
}

// 来源只由可信票据绑定，不接收浏览器请求中的身份自声明。
const requestPath = (request: FastifyRequest) => request.url.split("?")[0];

/** 仅信任显式启用且经本机代理覆盖的协议头；公网客户端自报不作真值。 */
export function requestProtocols(request: FastifyRequest, trustEdgeProtocol = false) {
  const upstreamProtocol = `HTTP/${request.raw.httpVersion}`;
  const peer = request.raw.socket.remoteAddress;
  const localPeer = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  const value = request.headers["x-forwarded-protocol-version"];
  const clientProtocol = trustEdgeProtocol && localPeer && typeof value === "string"
    && /^HTTP\/(1\.0|1\.1|2\.0|3\.0)$/.test(value) ? value : undefined;
  return { upstreamProtocol, clientProtocol, protocolSource: clientProtocol ? "trusted_edge" : "unavailable" };
}

/** 被动挂载到同一 Fastify 进程，不代理请求、不新增采集网络跳转。 */
export function registerCollectionHooks(app: FastifyInstance, deps: CollectionHooksDependencies) {
  const { findCommerceSession, recordResearch, persistResearchSession, collectableRequest, now, hashIp } = deps;
  app.addHook("onRequest", async (request: TraceRequest) => {
    request.traceStart = process.hrtime.bigint();
    request.traceAppReceivedAt = now();
    const clientRequestId = String(request.headers["x-request-id"] ?? "");
    request.traceClientRequestId = /^[A-Za-z0-9._:-]{1,100}$/.test(clientRequestId) ? clientRequestId : undefined;
    request.tracePageLinkage = readRequestPageLinkage(request.headers, request.traceClientRequestId);
  });

  // 钩子阶段就是字段口径：解析失败时没有bodyParsedAt，不伪造阶段完成。
  app.addHook("preValidation", async (request: TraceRequest) => { request.traceBodyParsedAt = now(); });
  app.addHook("onSend", async (request: TraceRequest, reply, payload) => {
    request.traceResponseReadyAt ??= now();
    const pathname = requestPath(request);
    if (typeof payload === "string" && String(reply.getHeader("content-type")).includes("text/html")
      && !pathname.startsWith("/api/") && collectableRequest(pathname)) {
      const seeded = seedDocumentPage(payload, request.id, pathname);
      if (seeded) {
        request.tracePageLinkage = { ...seeded.context, linkageVersion: 1, linkageEvidence: "server_document" };
        // 每次导航有独立文档身份，不能缓存并复用上一份 HTML 的种子。
        reply.header("Cache-Control", "no-store");
        return seeded.html;
      }
    }
    return payload;
  });

  // 响应完成后沿用白名单记录请求，先写证据，再持久化会话计数。
  app.addHook("onResponse", async (request: TraceRequest, reply) => {
    // 先取响应完成时钟，避免把后续采集写库耗时算进业务处理耗时。
    const end = process.hrtime.bigint();
    const finishedAt = now();
    const pathname = requestPath(request);
    if (!request.traceSessionId || !collectableRequest(pathname)) return;
    const session = findCommerceSession(request.traceSessionId);
    if (!session || !session.collectionTaskId) return;
    const write = () => {
      if (deps.isCollectionActive?.(session) === false) return;
      const closed = deps.isHumanCollectionClosed?.(session) ?? false;
      if (!closed && request.method === "GET" && pathname === "/") deps.onBusinessHome?.(session);
      const durationMs = request.traceStart ? Number(end - request.traceStart) / 1_000_000 : 0;
      if (!closed) {session.requestCount += 1;session.endedAt = finishedAt;}
      const query = request.url.includes("?") ? new URL(request.url, "http://tracecart.local").searchParams : new URLSearchParams();
      const referer = (() => {
        try { const parsed = new URL(String(request.headers.referer ?? "")); return parsed.pathname; } catch { return ""; }
      })();
      const row = {
        // 保留旧字段的响应完成含义；新增字段提供准确阶段，历史数据不回填。
        requestId: request.id, sessionId: session.sessionId, serverReceivedAt: finishedAt,
        appReceivedAt: request.traceAppReceivedAt, bodyParsedAt: request.traceBodyParsedAt,
        responseReadyAt: request.traceResponseReadyAt, responseFinishedAt: finishedAt,
        appReceivedMonotonicNs: request.traceStart?.toString(), responseFinishedMonotonicNs: end.toString(),
        timingMethod: "application_hooks", serverTimestampSemantics: "response_finished",
        clientRequestId: request.traceClientRequestId ?? "", method: request.method, path: pathname,
        ...request.tracePageLinkage,
        routeTemplate: String(request.routeOptions.url ?? pathname), queryKeys: Array.from(new Set(query.keys())).sort(), statusCode: reply.statusCode,
        durationMs: Number(durationMs.toFixed(3)), responseBytes: Number(reply.getHeader("content-length") ?? 0),
        requestBytes: Number(request.headers["content-length"] ?? 0), protocol: `HTTP/${request.raw.httpVersion}`,
        ...requestProtocols(request, deps.trustEdgeProtocol),
        sourceIp: hashIp(request.ip), userAgent: String(request.headers["user-agent"] ?? ""),
        secChUa: String(request.headers["sec-ch-ua"] ?? ""), secChUaPlatform: String(request.headers["sec-ch-ua-platform"] ?? ""),
        secChUaMobile: String(request.headers["sec-ch-ua-mobile"] ?? ""), accept: String(request.headers.accept ?? ""),
        acceptLanguage: String(request.headers["accept-language"] ?? ""), contentType: String(request.headers["content-type"] ?? ""),
        secFetchSite: String(request.headers["sec-fetch-site"] ?? ""), secFetchMode: String(request.headers["sec-fetch-mode"] ?? ""),
        secFetchDest: String(request.headers["sec-fetch-dest"] ?? ""), secFetchUser: String(request.headers["sec-fetch-user"] ?? ""),
        requestParametersJson: JSON.stringify({ query: sanitizedRequestParameters(Object.fromEntries(query.entries())), body: sanitizedRequestParameters(request.body) }),
        referer, origin: String(request.headers.origin ?? ""), hasCookie: Boolean(request.headers.cookie),
        hasAuthorization: Boolean(request.headers.authorization),
      };
      recordResearch(session, closed ? "post_collection_request" : "request", row);
      if (!closed) persistResearchSession(session);
    };
    if (deps.transaction) deps.transaction(write);
    else write();
  });
}
