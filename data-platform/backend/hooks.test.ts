import Fastify from "fastify";
import { describe, expect, it, test } from "vitest";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";
import { registerCollectionHooks } from "./hooks";

describe("采集钩子隔离", () => {
  it("仅为白名单内的研究会话记录一次请求，并过滤敏感请求材料", async () => {
    const app = Fastify();
    const session = { sessionId: "research-session", collectionTaskId: "fixture-task", requestCount: 0 } as StoredSession;
    const rows: Array<{ kind: string; data: Record<string, unknown> }> = [];
    let persisted = 0;
    registerCollectionHooks(app, {
      findCommerceSession: (id) => id === session.sessionId ? session : undefined,
      recordResearch: (_session, kind, data) => { rows.push({ kind, data }); },
      persistResearchSession: () => { persisted += 1; },
      collectableRequest: (pathname) => pathname === "/api/store/catalog",
      now: () => "2026-12-01T00:00:00.000Z",
      hashIp: () => "hashed-ip",
    });
    // 会话仍由同进程组装层建立；采集模块本身不签票、不调用其他服务。
    app.addHook("onRequest", async (request: TraceRequest) => { request.traceSessionId = session.sessionId; });
    app.get("/api/store/catalog", async () => ({ products: [] }));
    app.get("/api/health", async () => ({ status: "ok" }));
    try {
      await app.inject({ url: "/api/store/catalog?search=private-value", headers: {
        "x-request-id": "client-request-1", "x-tracecart-actor": "script.playwright",
        cookie: "raw-cookie-fixture", authorization: "Bearer raw-secret-fixture",
      } });
      await app.inject({ url: "/api/health" });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "request", data: {
        sessionId: session.sessionId, clientRequestId: "client-request-1", path: "/api/store/catalog",
        queryKeys: ["search"], sourceIp: "hashed-ip",
        hasCookie: true, hasAuthorization: true,
      } });
      expect(rows[0].data).not.toHaveProperty("actorClaim");
      expect(JSON.stringify(rows)).not.toContain("script.playwright");
      expect(session.requestCount).toBe(1);
      expect(persisted).toBe(1);
      expect(JSON.stringify(rows)).not.toMatch(/private-value|raw-cookie-fixture|raw-secret-fixture/);
    } finally { await app.close(); }
  });

  it("普通会话不会因采集钩子被写入研究记录", async () => {
    const app = Fastify();
    let writes = 0;
    registerCollectionHooks(app, {
      findCommerceSession: () => ({ sessionId: "guest", requestCount: 0 }) as StoredSession,
      recordResearch: () => { writes += 1; }, persistResearchSession: () => { writes += 1; },
      collectableRequest: () => true, now: () => "now", hashIp: () => "hashed-ip",
    });
    app.addHook("onRequest", async (request: TraceRequest) => { request.traceSessionId = "guest"; });
    app.get("/", async () => ({}));
    try { await app.inject({ url: "/" }); expect(writes).toBe(0); }
    finally { await app.close(); }
  });
});

test("客户端与上游协议分别保存，仅显式信任回环代理覆盖的协议头", async () => {
  const rows: any[] = [];
  const session = { sessionId: "session", collectionTaskId: "fixture-task", requestCount: 0 } as StoredSession;
  const app = Fastify();
  registerCollectionHooks(app, {
    findCommerceSession: () => session, recordResearch: (_session, _kind, data) => rows.push(data),
    persistResearchSession: () => {}, collectableRequest: () => true, now: () => new Date().toISOString(),
    hashIp: () => "hash", trustEdgeProtocol: true,
  });
  app.addHook("onRequest", async (request: TraceRequest) => { request.traceSessionId = "session"; });
  app.get("/", async () => ({ ok: true }));
  try {
    await app.inject({ url: "/", remoteAddress: "127.0.0.1", headers: { "x-forwarded-protocol-version": "HTTP/2.0" } });
    expect(rows[0]).toMatchObject({ clientProtocol: "HTTP/2.0", upstreamProtocol: "HTTP/1.1", protocol: "HTTP/1.1", protocolSource: "trusted_edge" });
    await app.inject({ url: "/", remoteAddress: "203.0.113.1", headers: { "x-forwarded-protocol-version": "HTTP/3.0" } });
    expect(rows[1].clientProtocol).toBeUndefined();
    expect(rows[1].protocolSource).toBe("unavailable");
    await app.inject({ url: "/", remoteAddress: "127.0.0.1", headers: { "x-forwarded-protocol-version": "spoofed" } });
    expect(rows[2].clientProtocol).toBeUndefined();
  } finally { await app.close(); }
});

test("请求到达、解析、响应就绪和完成分别记录，慢请求不会被误排到快请求之后", async () => {
  const rows: any[] = [];
  const session = { sessionId: "s", collectionTaskId: "fixture-task", requestCount: 0 } as StoredSession;
  const app = Fastify();
  registerCollectionHooks(app, {
    findCommerceSession: () => session, recordResearch: (_s, _k, data) => rows.push(data),
    persistResearchSession: () => {}, collectableRequest: () => true,
    now: () => new Date().toISOString(), hashIp: () => "hash",
  });
  app.addHook("onRequest", async (request: TraceRequest) => { request.traceSessionId = "s"; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  app.get("/slow", async () => { entered(); await new Promise(resolve => setTimeout(resolve, 35)); return {}; });
  app.post("/fast", async () => ({}));
  try {
    const slow = app.inject({ url: "/slow" });
    const waiting = slow.then(response => response);
    await started;
    await app.inject({ method: "POST", url: "/fast", payload: { quantity: 1 } });
    await waiting;
    const a = rows.find(r => r.path === "/slow"), b = rows.find(r => r.path === "/fast");
    expect(BigInt(a.appReceivedMonotonicNs)).toBeLessThan(BigInt(b.appReceivedMonotonicNs));
    expect(BigInt(a.responseFinishedMonotonicNs)).toBeGreaterThan(BigInt(b.responseFinishedMonotonicNs));
    for (const row of rows) {
      expect(row).toMatchObject({ timingMethod: "application_hooks", serverTimestampSemantics: "response_finished" });
      expect(Date.parse(row.appReceivedAt)).toBeLessThanOrEqual(Date.parse(row.bodyParsedAt));
      expect(Date.parse(row.bodyParsedAt)).toBeLessThanOrEqual(Date.parse(row.responseReadyAt));
      expect(Date.parse(row.responseReadyAt)).toBeLessThanOrEqual(Date.parse(row.responseFinishedAt));
      expect(row.serverReceivedAt).toBe(row.responseFinishedAt);
      expect(row.durationMs).toBeCloseTo(Number(BigInt(row.responseFinishedMonotonicNs) - BigInt(row.appReceivedMonotonicNs)) / 1e6, 2);
    }
    await app.inject({ method: "POST", url: "/fast", headers: { "content-type": "application/json" }, payload: "{" });
    expect(rows.at(-1).statusCode).toBe(400);
    expect(rows.at(-1).bodyParsedAt).toBeUndefined();
    expect(rows.at(-1).responseFinishedAt).toBeTruthy();
  } finally { await app.close(); }
});


test("任务标签页结束后，其他普通HTTP请求只保留审计且不更新样本计数",async()=>{
 const app=Fastify();const session={sessionId:"s",collectionTaskId:"fixture-task",sourceSubtype:"human.manual",requestCount:3,endedAt:"original"} as StoredSession;
 const rows:any[]=[];let home=0,persisted=0;
 registerCollectionHooks(app,{findCommerceSession:()=>session,recordResearch:(_s,kind,data)=>rows.push({kind,data}),persistResearchSession:()=>{persisted++;},collectableRequest:()=>true,now:()=>new Date().toISOString(),hashIp:()=>"hash",isHumanCollectionClosed:()=>true,onBusinessHome:()=>{home++;}});
 app.addHook("onRequest",async(request:TraceRequest)=>{request.traceSessionId="s";});app.get("/",async()=>({}));
 try{await app.inject({url:"/",headers:{"sec-fetch-dest":"document"}});expect(rows[0].kind).toBe("post_collection_request");expect(session.requestCount).toBe(3);expect(session.endedAt).toBe("original");expect(home).toBe(0);expect(persisted).toBe(0);}finally{await app.close();}
});
