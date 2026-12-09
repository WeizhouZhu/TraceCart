import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { hash } from "@node-rs/argon2";
import { DatabaseSync } from "node:sqlite";
import parquet from "parquetjs-lite";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { secretDigest } from "../shared/security";
import { products } from "../../commerce-platform/backend/catalog";
import type { CheckoutDraft } from "../../contracts/types";
import { MAX_TASK_TICKET_COUNT, type TaskTicket } from "../../contracts/task";

// 只使用临时隔离库验证组合后的真实接口，绝不连接远程或现行研究数据库。
const directory = mkdtempSync(path.join(tmpdir(), "tracecart-boundaries-"));
const scriptKey = "integration-script-key";
const agentKey = "integration-agent-key";
const secret = "integration-cookie-secret-at-least-32-characters";
let storefront: FastifyInstance;
let control: FastifyInstance;
let adminCookie: string;
const target = products.find((product) => product.id === "product-12")!;
const checkout: CheckoutDraft = {
  address: { recipient: "测试用户", phone: "13800138000", province: "广东省", city: "广州市", district: "天河区", detail: "测试路 1 号" },
  deliveryMethod: "standard", couponCode: "", giftWrap: false, invoice: false, note: "",
};
function cookie(response: { headers: Record<string, unknown> }, name: string) {
  const values = response.headers["set-cookie"];
  const headers = Array.isArray(values) ? values : [String(values)];
  const value = headers.find((header) => String(header).startsWith(name + "="));
  if (!value) throw new Error(`Missing test cookie ${name}`);
  return String(value).split(";")[0];
}
function counts() {
  const db = new DatabaseSync(path.join(directory, "data.sqlite"), { readOnly: true });
  try { return db.prepare("SELECT (SELECT COUNT(*) FROM sessions) AS sessions,(SELECT COUNT(*) FROM records) AS records").get(); }
  finally { db.close(); }
}
async function issue(scenarioId: string, recoveryFault?: string) {
  const result = await control.inject({ method: "POST", url: "/api/collect", headers: { authorization: `Bearer ${scriptKey}` },
    payload: { scenarioId, sourceSubtype: "script.playwright", batchId: "integration-qa", runnerId: "boundaries-test", ...(scenarioId === "compare" ? {} : { targetProductId: target.id }), ...(recoveryFault ? { recoveryFault } : {}) } });
  expect(result.statusCode).toBe(201);
  const ticket = result.json();
  // 这组接口回归冻结旧四任务，独立于新五任务的开始/结束契约。
  const db = new DatabaseSync(path.join(directory, "data.sqlite"));
  try {
    const row = db.prepare("SELECT data_json FROM tasks WHERE id=?").get(ticket.taskInstanceId)!;
    const task = JSON.parse(String(row.data_json));
    delete task.maxDurationSeconds; delete task.foregroundRequired;
    task.scenarioId = scenarioId;
    task.taskVersion = scenarioId === "compare" ? "compare-v2" : `${scenarioId}-v1`;
   
    task.targetQuantity = 1;
    task.categoryId = scenarioId === "compare" ? "computing" : target.categoryId;
    task.taskText = scenarioId === "compare" ? "比较电脑办公大类至少三件不同商品，每件停留至少五秒，不下单。" : `历史四任务夹具：${scenarioId}。`;

    // 旧版恢复夹具把两种新任务合并到recovery时，同步重分配该类型的序号及数字版本。
    const serial = Number(db.prepare("SELECT COALESCE(MAX(task_sequence),0)+1 AS n FROM tasks WHERE scenario_id=? AND id<>?").get(scenarioId, task.id)!.n);
    const { numericTaskRevision } = await import("../../contracts/task-revision");
    db.prepare("UPDATE tasks SET scenario_id=?,task_version=?,task_sequence=?,data_json=? WHERE id=?")
      .run(scenarioId, numericTaskRevision(task.taskVersion), serial, JSON.stringify(task), task.id);
  } finally { db.close(); }
  const claim = await storefront.inject({ method: "POST", url: "/api/claim", payload: { token: new URL(ticket.url).hash.slice(1) } });
  expect(claim.statusCode).toBe(200);
  expect(claim.json()).toEqual({ claimed: true, redirectTo: "/" });
  return { taskId: ticket.taskInstanceId as string, cookie: cookie(claim, "tc_session") };
}
async function evidence(sessionCookie: string) {
  const snapshot = await storefront.inject({ method: "POST", url: "/api/client-info", headers: { cookie: sessionCookie },
    payload: { snapshotId: randomUUID(), pageViewId: "fixture", schemaVersion: 3, sdkVersion: "fixture", components: {} } });
  expect(snapshot.json().accepted).toBe(true);
  const events = await storefront.inject({ method: "POST", url: "/api/events", headers: { cookie: sessionCookie }, payload: {
    batchId: randomUUID(), firstSequence: 1, lastSequence: 1, pageViewId: "fixture", pointerSampling: { documentId: "fixture", mode: "fixed_interval", intervalMs: 100, frequencyHz: 10, observed: 0, sampled: 0, timerTicks: 1, skippedUnknownPosition: 1, skippedHidden: 0, delayedTicks: 0, maxTickGapMs: 100 }, dropped: { capacity: 0 }, events: [{ id: randomUUID(), eventType: "click", sequence: 1, clientTimestamp: new Date().toISOString(), route: "/", payload: {} }],
  } });
  expect(events.json().accepted).toBe(1);
}
// 旧业务夹具仍须通过真实收尾接口，才能进入“有效样本”展示。
async function endFixture(session: {cookie:string;taskId:string}) {
  const identity=(await storefront.inject({url:"/api/client-session",headers:{cookie:session.cookie}})).json();
  await control.inject({method:"POST",url:"/api/collection/start",headers:{authorization:`Bearer ${scriptKey}`},payload:{taskId:session.taskId,sessionId:identity.sessionId}});
  const db=new DatabaseSync(path.join(directory,"data.sqlite"));
  const docs=db.prepare("SELECT json_extract(data_json,'$.documentId') AS doc,MAX(json_extract(data_json,'$.sequence')) AS seq,json_extract(data_json,'$.route') AS route FROM records WHERE task_id=? AND kind='trajectory' GROUP BY 1").all(session.taskId);db.close();
  const documents=[];
  for(const row of docs){
    const sequence=Number(row.seq)+1;documents.push({documentId:String(row.doc),finalSequence:sequence,eventCount:sequence});
    const response=await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:session.cookie},payload:{batchId:randomUUID(),firstSequence:sequence,lastSequence:sequence,
      pointerSampling:{documentId:row.doc,mode:"fixed_interval",intervalMs:100,frequencyHz:10,observed:0,sampled:0,timerTicks:1,skippedUnknownPosition:1,skippedHidden:0,delayedTicks:0,maxTickGapMs:100},dropped:{capacity:0},
      events:[{id:randomUUID(),eventType:"document_end",sequence,clientTimestamp:new Date().toISOString(),route:String(row.route),payload:{documentId:row.doc,finalSequence:sequence,eventCount:sequence}}]}});
    expect(response.json().accepted).toBe(1);
  }
  const end=await control.inject({method:"POST",url:"/api/collection/end",headers:{authorization:`Bearer ${scriptKey}`},payload:{taskId:session.taskId,sessionId:identity.sessionId,documents}});
  expect(end.statusCode).toBe(200);
}
async function order(sessionCookie: string, productId: string, couponCode = "") {
  const product = products.find((item) => item.id === productId)!;
  const added = await storefront.inject({ method: "POST", url: "/api/store/cart/items", headers: { cookie: sessionCookie },
    payload: { productId, variantId: product.variants.find((variant) => variant.stock > 0)!.id, quantity: 1 } });
  expect(added.statusCode).toBe(201);
  return storefront.inject({ method: "POST", url: "/api/orders", headers: { cookie: sessionCookie }, payload: { checkout: { ...checkout, couponCode }, idempotencyKey: randomUUID() } });
}
async function pay(sessionCookie: string, orderId: string) {
  const created = await storefront.inject({ method: "POST", url: "/api/payments", headers: { cookie: sessionCookie }, payload: { orderId, method: "qr" } });
  expect(created.statusCode).toBe(201);
  expect(created.json()).not.toHaveProperty("outcome");
  return storefront.inject({ method: "POST", url: `/api/payments/${created.json().id}/confirm`, headers: { cookie: sessionCookie } });
}

beforeAll(async () => {
  const client = path.join(directory, "client"); mkdirSync(client); writeFileSync(path.join(client, "index.html"), "<html><body>fixture</body></html>");
  mkdirSync(path.join(client, "assets")); writeFileSync(path.join(client, "assets", "private.js"), "/* private-management-fixture */");
  const env = { TRACECART_DATA_DIR: directory, TRACECART_CLIENT_DIR: client, TRACECART_CONTROL_CLIENT_DIR: client,
    COOKIE_SECRET: secret, COOKIE_SECURE: "false", SCRIPT_API_KEY_DIGEST: secretDigest(scriptKey, secret),
    PUBLIC_ORIGIN: "http://shop.test", CONTROL_ORIGIN: "http://control.test", LOG_LEVEL: "silent",
    AGENT_API_KEY_DIGEST: secretDigest(agentKey, secret),
    ADMIN_PASSWORD_HASH: await hash("integration-admin-password") };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { createApplication } = await import("../app");
  vi.stubEnv("TRACECART_SURFACE", "storefront"); storefront = (await createApplication()).app;
  vi.stubEnv("TRACECART_SURFACE", "control"); control = (await createApplication()).app;
  const login = await control.inject({ method: "POST", url: "/api/admin/login", payload: { password: "integration-admin-password" } });
  expect(login.statusCode).toBe(200); adminCookie = cookie(login, "tc_admin");
});
afterAll(async () => {
  await Promise.all([storefront?.close(), control?.close()]); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true });
});

it("切换与回退只接受当次启用后领取的会话，旧数据保留原版本", async () => {
  const url = "/api/admin/data-version";
  const headers = { cookie: adminCookie };
  const switchVersion = (revision: number, step: 1 | -1) =>
    control.inject({ method: "POST", url, headers, payload: { revision, step } });
  const identity = async (sessionCookie: string) =>
    (await storefront.inject({ url: "/api/client-session", headers: { cookie: sessionCookie } })).json();
  const sendBatch = (sessionCookie: string, sessionId: string, dataVersion: number) =>
    storefront.inject({ method: "POST", url: "/api/events", headers: { cookie: sessionCookie },
      payload: { expectedSessionId: sessionId, dataVersion, events: [{ id: randomUUID(), route: "/", eventType: "click" }] } });

  expect((await control.inject({ method: "POST", url, payload: { revision: 0, step: 1 } })).statusCode).toBe(401);
  const initial = (await control.inject({ url, headers })).json();
  const old = await issue("compare");
  const oldIdentity = await identity(old.cookie);
  await evidence(old.cookie);
  const advanced = await switchVersion(initial.revision, 1);
  expect(advanced.statusCode).toBe(200);
  expect((await storefront.inject({ url: "/api/health" })).json().dataVersion).toBe(3);
  expect((await switchVersion(initial.revision, 1)).statusCode).toBe(409);

  const before = counts();
  expect((await identity(old.cookie)).paused).toBe(true);
  expect((await sendBatch(old.cookie, oldIdentity.sessionId, 2)).json().code).toBe("collection_paused");
  const snapshot = await storefront.inject({ method: "POST", url: "/api/client-info", headers: { cookie: old.cookie },
    payload: { snapshotId: randomUUID(), expectedSessionId: oldIdentity.sessionId, dataVersion: 2, components: {} } });
  expect(snapshot.json().code).toBe("collection_paused");
  await storefront.inject({ url: "/", headers: { cookie: old.cookie, accept: "text/html" } });
  expect(counts()).toEqual(before);
  const start = await control.inject({ method: "POST", url: "/api/collection/start", headers: { authorization: `Bearer ${scriptKey}` },
    payload: { taskId: old.taskId, sessionId: oldIdentity.sessionId } });
  expect(start.statusCode).toBe(409);

  const newer = await issue("compare");
  const newerIdentity = await identity(newer.cookie);
  expect(newerIdentity).toMatchObject({ dataVersion: 3, paused: false });
  expect((await sendBatch(newer.cookie, newerIdentity.sessionId, 3)).json().accepted).toBe(1);
  const agentTicket = await control.inject({ method: "POST", url: "/api/collect",
    headers: { authorization: `Bearer ${agentKey}` },
    payload: { scenarioId: "compare", sourceSubtype: "ai.visual_gui", batchId: "version-qa", runnerId: "fixture",
      actorMetadata: { modelName: "fixture-model", modelVersion: "fixture-v1" } } });
  expect(agentTicket.statusCode).toBe(201);
  const agentClaim = await storefront.inject({ method: "POST", url: "/api/claim",
    payload: { token: new URL(agentTicket.json().url).hash.slice(1) } });
  expect(agentClaim.statusCode).toBe(200);
  const agentCookie = cookie(agentClaim, "tc_session");
  const agentIdentity = await identity(agentCookie);
  expect(agentIdentity).toMatchObject({ dataVersion: 3, collectionRevision: advanced.json().revision, paused: false });
  expect((await sendBatch(agentCookie, agentIdentity.sessionId, 3)).json().accepted).toBe(1);
  const rolledBack = await switchVersion(advanced.json().revision, -1);
  expect(rolledBack.statusCode).toBe(200);
  expect(rolledBack.json().version).toBe(2);
  expect((await sendBatch(old.cookie, oldIdentity.sessionId, 2)).json().code).toBe("collection_paused");
  expect((await sendBatch(newer.cookie, newerIdentity.sessionId, 3)).json().code).toBe("collection_paused");
  expect((await sendBatch(agentCookie, agentIdentity.sessionId, 3)).json().code).toBe("collection_paused");

  const fresh = await issue("compare");
  const freshIdentity = await identity(fresh.cookie);
  expect(freshIdentity).toMatchObject({ dataVersion: 2, paused: false });
  expect((await sendBatch(fresh.cookie, freshIdentity.sessionId, 2)).json().accepted).toBe(1);
  const db = new DatabaseSync(path.join(directory, "data.sqlite"), { readOnly: true });
  try {
    const version = db.prepare("SELECT data_version FROM sessions WHERE id=?");
    expect(version.get(oldIdentity.sessionId)?.data_version).toBe(2);
    expect(version.get(newerIdentity.sessionId)?.data_version).toBe(3);
    expect(version.get(agentIdentity.sessionId)?.data_version).toBe(3);
  } finally {
    db.close();
  }
});

describe("同进程组合后的核心接口链路", () => {

  it("匿名控制登录无需管理资源，管理资源仅允许已认证会话", async () => {
    const login = await control.inject({ url: "/" });
    expect(login.statusCode).toBe(200);
    expect(login.body).toContain("管理登录");
    expect(login.body).not.toMatch(/数据采集|轨迹|测试数据|assets\//);
    expect((await control.inject({ url: "/assets/private.js" })).statusCode).toBe(401);
    const resource = await control.inject({ url: "/assets/private.js", headers: { cookie: adminCookie } });
    expect(resource.statusCode).toBe(200);
    expect(resource.body).toContain("private-management-fixture");
    expect((await control.inject({ url: "/", headers: { cookie: adminCookie } })).body).toContain("fixture");
    const taskLogin = await control.inject({ url: "/tasks" });
    expect(taskLogin.statusCode).toBe(200);
    expect(taskLogin.body).toContain("管理登录");
    expect(taskLogin.body).toContain("location.pathname==='/tasks'?'/tasks':'/'");
    const taskPage = await control.inject({ url: "/tasks", headers: { cookie: adminCookie } });
    expect(taskPage.statusCode).toBe(200);
    expect(taskPage.body).toContain("fixture");
    expect((await control.inject({ url: "/tasks/invalid", headers: { cookie: adminCookie } })).statusCode).toBe(404);
  });

  it("商城和控制面边界保持，普通访问不产生研究记录", async () => {
    const before = counts();
    expect((await storefront.inject({ method: "POST", url: "/api/collect" })).statusCode).toBe(404);
    expect((await control.inject({ url: "/api/store/catalog" })).statusCode).toBe(404);
    expect((await control.inject({ method: "POST", url: "/api/admin/export" })).statusCode).toBe(401);
    const session = await storefront.inject({ url: "/api/session" });
    expect(session.statusCode).toBe(200);
    expect(Object.keys(session.json())).toEqual(["sessionId"]);
    expect((await control.inject({ url: "/api/session" })).statusCode).toBe(404);
    await storefront.inject({ url: "/api/store/catalog" });
    expect(counts()).toEqual(before);
  });
  it("人类领取页对应一次性票据，只有人类可读取任务页面接口", async () => {
    const issued = await control.inject({ method: "POST", url: "/api/admin/task-tickets", headers: { cookie: adminCookie },
      payload: { label: "human", sourceSubtype: "human.manual", scenarioId: "compare", batchId: "human-fixture", subjectId: "subject-fixture" } });
    expect(issued.statusCode).toBe(201);
    const token = new URL(issued.json().url).hash.slice(1);
    const claimed = await storefront.inject({ method: "POST", url: "/api/claim", payload: { token } });
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toEqual({ claimed: true, redirectTo: "/task" });
    expect((await storefront.inject({ url: "/api/task", headers: { cookie: cookie(claimed, "tc_session") } })).statusCode).toBe(200);
    expect((await storefront.inject({ method: "POST", url: "/api/claim", payload: { token } })).statusCode).toBe(410);
  });
  it.each([
    ["purchase", undefined], ["coupon", undefined], ["recovery", "network_error"], ["recovery", "out_of_stock"],
  ])("%s/%s 保持业务证据、采集与独立判定", async (scenario, fault) => {
    const session = await issue(scenario!, fault);
    expect((await storefront.inject({ url: "/api/task", headers: { cookie: session.cookie } })).statusCode).toBe(404);
    await evidence(session.cookie);
    const other = products.find(product => product.categoryId !== target.categoryId)!;
    expect((await storefront.inject({ url: "/api/store/products/" + encodeURIComponent(other.slug), headers: { cookie: session.cookie } })).statusCode).toBe(200);
    let couponCode = "";
    if (scenario === "coupon") {
      const coupons = (await storefront.inject({ url: "/api/store/coupons", headers: { cookie: session.cookie } })).json().coupons;
      couponCode = coupons.sort((a: { amount: number }, b: { amount: number }) => b.amount - a.amount)[0].id;
    }
    let created = await order(session.cookie, target.id, couponCode);
    if (fault === "out_of_stock") {
      expect(created.statusCode).toBe(409);
      await storefront.inject({ method: "DELETE", url: "/api/store/cart", headers: { cookie: session.cookie } });
      const replacement = products.find((item) => item.id !== target.id && item.categoryId === target.categoryId && item.variants.some((variant) => variant.stock > 0))!;
      created = await order(session.cookie, replacement.id);
    }
    expect(created.statusCode).toBe(201);
    let paid = await pay(session.cookie, created.json().id);
    if (fault === "network_error") { expect(paid.json().status).toBe("failed"); paid = await pay(session.cookie, created.json().id); }
    expect(paid.json().status).toBe("succeeded");
    await endFixture(session);
    const verdict = await control.inject({ method: "POST", url: "/api/verify", headers: { authorization: `Bearer ${scriptKey}` }, payload: { taskId: session.taskId } });
    expect(verdict.statusCode).toBe(200); expect(verdict.json()).toMatchObject({ status: "passed", qualityPassed: true });
  }, 12000);
  it("比较任务通过既有浏览和停留证据完成，不创建订单", async () => {
    const session = await issue("compare");
    await evidence(session.cookie);
    const items = products.filter((product) => product.categoryId === "computing").slice(0, 3);
    const start = Date.now();
    const events = [];
    for (const [index, product] of items.entries()) {
      const route = "/product/" + encodeURIComponent(product.slug);
      const viewed = await storefront.inject({ url: "/api/store/products/" + encodeURIComponent(product.slug), headers: { cookie: session.cookie } });
      expect(viewed.statusCode).toBe(200);
      for (const [offset, eventType] of [[0, "page_view"], [6000, "route_leave"]] as const) {
        events.push({ id: randomUUID(), eventType, sequence: offset === 0 ? 1 : 2, pageViewId: `compare-${index}`,
          clientTimestamp: new Date(start + index * 7000 + offset).toISOString(), route, payload: { route } });
      }
    }
    // 历史v3以page_view/route_leave成对证明停留，不能用新单调时间锚替代。
    for (const event of events) {
      const batch = await storefront.inject({ method: "POST", url: "/api/events", headers: { cookie: session.cookie }, payload: { batchId: randomUUID(), firstSequence: event.sequence, lastSequence: event.sequence, pointerSampling: { documentId: event.pageViewId, mode: "fixed_interval", intervalMs: 100, frequencyHz: 10, observed: 0, sampled: event.sequence - 1, timerTicks: event.sequence, skippedUnknownPosition: 1, skippedHidden: 0, delayedTicks: 0, maxTickGapMs: 100 }, dropped: { capacity: 0 }, events: [event] } });
      expect(batch.json().accepted).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await endFixture(session);
    const verdict = await control.inject({ method: "POST", url: "/api/verify", headers: { authorization: `Bearer ${scriptKey}` }, payload: { taskId: session.taskId } });
    expect(verdict.json()).toMatchObject({ status: "passed", qualityPassed: true });
  });
  it("数据展示及导出仍读取同一采集库，ZIP可由既有下载接口取得", async () => {
    const summary = await control.inject({ url: "/api/admin/summary", headers: { cookie: adminCookie } });
    // 尚未完成的人类会话不再进入统计或导出。
    expect(summary.json().totals.sessions).toBe(5);
    expect(summary.json().subtypeTasks["script.playwright"]).toEqual({compare:1,purchase:1,coupon:1,recovery_network:1,recovery_stock:1});
    expect(Object.values(summary.json().subtypeTasks as Record<string,Record<string,number>>).reduce((sum,tasks)=>sum+Object.values(tasks).reduce((a,b)=>a+b,0),0)).toBe(summary.json().totals.sessions);
    expect(Object.keys(summary.json().taskTypes)).toEqual(expect.arrayContaining(["compare", "purchase", "coupon", "recovery_network", "recovery_stock"]));
    const sample = summary.json().recentSessions[0];
    expect(sample.sampleId).toMatch(/^(?:0[1-5]|历史)-\d{4}(?:-S\d+)?$/);
    const resolved = await control.inject({ url: `/api/admin/review/samples/${encodeURIComponent(sample.sampleId)}`, headers: { cookie: adminCookie } });
    expect(resolved.json()).toMatchObject({ sessionId: sample.sessionId, sampleId: sample.sampleId, collected: true });
    expect((await control.inject({ url: `/api/admin/review/samples/${encodeURIComponent(sample.sampleId)}` })).statusCode).toBe(401);
    const exported = await control.inject({ method: "POST", url: "/api/admin/export", headers: { cookie: adminCookie } });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().files.map((file: { name: string }) => file.name)).toEqual(expect.arrayContaining(["sessions.parquet", "requests.parquet", "trajectories.parquet", "pointer_capture_audit.parquet", "tasks.ndjson"]));
    const download = await control.inject({ url: exported.json().archive.url, headers: { cookie: adminCookie } });
    expect(download.statusCode).toBe(200); expect(download.rawPayload.subarray(0, 2).toString()).toBe("PK");
    // 验证真实ZIP里的样本号，而不依赖归档完成后已经删除的中间文件。
    const zip = download.rawPayload;
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    let sessionParquet: Buffer | undefined;
    for (let offset = central; offset >= 0 && zip.readUInt32LE(offset) === 0x02014b50;) {
      const nameLength = zip.readUInt16LE(offset + 28), extraLength = zip.readUInt16LE(offset + 30), commentLength = zip.readUInt16LE(offset + 32);
      if (zip.subarray(offset + 46, offset + 46 + nameLength).toString() === "sessions.parquet") {
        const local = zip.readUInt32LE(offset + 42);
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const compressed = zip.subarray(start, start + zip.readUInt32LE(offset + 20));
        sessionParquet = zip.readUInt16LE(offset + 10) === 8 ? inflateRawSync(compressed) : compressed;
        break;
      }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    expect(sessionParquet).toBeDefined();
    const parquetPath = path.join(directory, "exported-sessions.parquet");
    writeFileSync(parquetPath, sessionParquet!);
    const reader = await parquet.ParquetReader.openFile(parquetPath);
    try {
      const rows: Record<string, unknown>[] = [];
      const cursor = reader.getCursor();
      for (let row = await cursor.next(); row; row = await cursor.next()) rows.push(row);
      expect(rows.find(row => row.session_id === sample.sessionId)).toMatchObject({ sample_id: sample.sampleId,data_version: 2 });
      for(const row of rows){expect(row).not.toHaveProperty("collector_version");expect(row).not.toHaveProperty("collection_plan_version");}
    } finally { await reader.close(); }
  });
  it("遥测按会话和事件ID幂等，批次写入故障整体回滚", async () => {
    const session = await issue("compare");
    const batchId = randomUUID();
    const event = { id: randomUUID(), eventType: "pointer_move", sequence: 1, pageViewId: "fixed-doc",
      clientTimestamp: new Date().toISOString(), route: "/", payload: { clientX: 10, clientY: 20 } };
    const payload = { batchId, sdkVersion: "2.3.0", pointerSampling: { documentId: "fixed-doc", mode: "fixed_interval",
      intervalMs: 100, frequencyHz: 10, observed: 1, sampled: 10, timerTicks: 10 }, events: [event, event] };
    const send = (body: unknown) => storefront.inject({ method: "POST", url: "/api/events", headers: { cookie: session.cookie }, payload: body as object });
    expect((await send(payload)).json()).toMatchObject({ committed: true, accepted: 1, duplicateCount: 1 });
    expect((await send({ ...payload, batchId: randomUUID() })).json()).toMatchObject({ committed: true, accepted: 0, duplicateCount: 2 });
    const db = new DatabaseSync(path.join(directory, "data.sqlite"));
    try {
      const rows = () => db.prepare("SELECT kind,data_json FROM records WHERE task_id=? AND kind IN ('trajectory','telemetry_batch')").all(session.taskId);
      expect(rows()).toHaveLength(2);
      const meta = rows().find(row => row.kind === "telemetry_batch")!;
      expect(JSON.parse(JSON.parse(String(meta.data_json)).pointerSamplingJson)).toMatchObject({ mode: "fixed_interval", sampled: 10 });
      // 强制中途失败：前面的批次摘要与轨迹也必须回滚。
      db.exec(`CREATE TRIGGER fail_test_trajectory BEFORE INSERT ON records WHEN NEW.kind='trajectory'
        AND json_extract(NEW.data_json,'$.eventType')='test_failure' BEGIN SELECT RAISE(ABORT,'fixture failure'); END`);
      const failed = await send({ ...payload, events: [{ ...event, id: randomUUID() }, { ...event, id: randomUUID(), eventType: "test_failure" }] });
      expect(failed.statusCode).toBe(500);
      expect(rows()).toHaveLength(2);
      db.exec("DROP TRIGGER fail_test_trajectory");
      expect((await send({ ...payload, events: [{ ...event, id: randomUUID() }] })).json().accepted).toBe(1);
      const storedSession = db.prepare("SELECT data_json FROM sessions WHERE task_id=?").get(session.taskId)!;
      expect(JSON.parse(String(storedSession.data_json)).trajectoryCount).toBe(2);
    } finally { db.close(); }
  });

});

// 插件持久队列不能因Cookie切换而写到另一个任务。
it("插件3.x强制绑定会话，错绑/未绑拒绝且不写轨迹", async () => {
  const session = await issue("purchase");
  const identity = await storefront.inject({url:"/api/client-session",headers:{cookie:session.cookie}});
  const payload = {sdkVersion:"3.0.0",events:[{id:randomUUID(),sequence:1,eventType:"click",route:"/",clientTimestamp:new Date().toISOString(),payload:{documentId:"binding-fixture"}}]};
  const before=counts();
  expect((await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:session.cookie},payload})).statusCode).toBe(409);
  expect((await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:session.cookie},payload:{...payload,expectedSessionId:randomUUID()}})).statusCode).toBe(409);
  expect(counts()).toEqual(before);
  const accepted=await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:session.cookie},payload:{...payload,expectedSessionId:identity.json().sessionId}});
  expect(accepted.json()).toMatchObject({committed:true,accepted:1});
});


it("仅人类明确授权可启用页面采集，机器不可开启且插件上传互斥", async () => {
  const machine = await issue("purchase");
  expect((await storefront.inject({method:"POST",url:"/api/human-capture/enable",headers:{cookie:machine.cookie},payload:{accepted:true}})).statusCode).toBe(404);
  expect((await storefront.inject({url:"/api/human-capture/module.js",headers:{cookie:machine.cookie}})).statusCode).toBe(404);
  const issued=await control.inject({method:"POST",url:"/api/admin/task-tickets",headers:{cookie:adminCookie},payload:{label:"human",sourceSubtype:"human.manual",scenarioId:"compare",subjectId:"consent-fixture",batchId:"human-consent"}});
  expect(issued.statusCode).toBe(201);
  const claimed=await storefront.inject({method:"POST",url:"/api/claim",payload:{token:new URL(issued.json().url).hash.slice(1)}});
  const humanCookie=cookie(claimed,"tc_session");
  expect((await storefront.inject({url:"/api/human-capture/module.js",headers:{cookie:humanCookie}})).statusCode).toBe(404);
  expect((await storefront.inject({method:"POST",url:"/api/human-capture/enable",headers:{cookie:humanCookie},payload:{accepted:false}})).statusCode).toBe(400);
  expect((await storefront.inject({method:"POST",url:"/api/human-capture/enable",headers:{cookie:humanCookie},payload:{accepted:true}})).json()).toMatchObject({enabled:true});
  const identity=(await storefront.inject({url:"/api/client-session",headers:{cookie:humanCookie}})).json();
  expect(identity.captureTransport).toBe("human_page");
  const payload={sdkVersion:"3.1.0",expectedSessionId:identity.sessionId,events:[{id:randomUUID(),sequence:1,eventType:"pointer_move",route:"/",clientTimestamp:new Date().toISOString(),payload:{documentId:"human-fixture",clientX:10,clientY:20}}]};
  expect((await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:humanCookie},payload})).statusCode).toBe(409);
  expect((await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:humanCookie},payload:{...payload,captureTransport:"human_page"}})).json()).toMatchObject({committed:true,accepted:1});
  const listed=(await control.inject({url:"/api/admin/review/tasks?sampleId=01-",headers:{cookie:adminCookie}})).json();
  expect(listed.tasks.find((t:{id:string})=>t.id===issued.json().taskInstanceId)).toBeUndefined();
  for (const suffix of ["", "/context", `/sessions/${identity.sessionId}/trajectory`]) {
    expect((await control.inject({url:`/api/admin/review/tasks/${issued.json().taskInstanceId}${suffix}`,headers:{cookie:adminCookie}})).statusCode).toBe(404);
  }
});


it("商城只返回单一应用入口，不再插入简化SSR首屏", async () => {
  for(const url of ["/","/search?category=outdoor","/product/"+target.slug]) {
    const response=await storefront.inject({url,headers:{accept:"text/html"}});
    expect(response.statusCode).toBe(200);expect(response.body).toContain("fixture");
    expect(response.body).not.toMatch(/ssr-content|ssr-style|partial-ssr/);
  }
});

it("管理员标记无效后仍可审阅详情但退出统计，重验不恢复、重复操作不重复审计", async () => {
  const db=new DatabaseSync(path.join(directory,"data.sqlite"));
  try {
    const sample=db.prepare("SELECT id,sample_id FROM tasks WHERE is_valid=1 LIMIT 1").get()!;
    const id=String(sample.id);const url=`/api/admin/review/tasks/${id}/invalidate`;
    const before=(await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json().totals.sessions;
    const rawBefore=Number(db.prepare("SELECT COUNT(*) AS n FROM records WHERE task_id=?").get(id)!.n);
    expect((await control.inject({method:"POST",url,payload:{}})).statusCode).toBe(401);
    expect((await control.inject({method:"POST",url,headers:{cookie:adminCookie},payload:{reason:"人工发现样本异常"}})).json()).toEqual({committed:true,isValid:false});
    expect(db.prepare("SELECT is_valid,manual_invalidated,validity_reason,invalidation_reason FROM tasks WHERE id=?").get(id)).toMatchObject({is_valid:0,manual_invalidated:1,validity_reason:"manual_invalidated",invalidation_reason:"人工发现样本异常"});
    expect((await control.inject({url:`/api/admin/review/tasks/${id}`,headers:{cookie:adminCookie}})).json().task).toMatchObject({isValid:false,manualInvalidated:true});
    expect((await control.inject({url:`/api/admin/review/tasks/${id}`})).statusCode).toBe(401);
    expect((await control.inject({url:`/api/admin/review/samples/${sample.sample_id}`,headers:{cookie:adminCookie}})).statusCode).toBe(404);
    expect((await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json().totals.sessions).toBe(before-1);
    expect((await control.inject({method:"POST",url:`/api/admin/tasks/${id}/verify`,headers:{cookie:adminCookie},payload:{}})).json()).toMatchObject({status:"passed",qualityPassed:true});
    expect(db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(id)?.is_valid).toBe(0);
    await control.inject({method:"POST",url,headers:{cookie:adminCookie},payload:{}});
    expect(Number(db.prepare("SELECT COUNT(*) AS n FROM records WHERE task_id=?").get(id)!.n)).toBe(rawBefore+1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE task_id=? AND kind='sample_invalidated'").get(id)?.n).toBe(1);
    const {ResearchDatabase}=await import("../research-db");const reopened=new ResearchDatabase(path.join(directory,"data.sqlite"));
    try {reopened.saveVerdict(reopened.getVerdict(id)!);expect(reopened.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(id)?.is_valid).toBe(0);}finally{reopened.close();}
  }finally{db.close();}
});


it("人类签发无需参与者编号，未采集完成的任务不出现在任何样本列表", async () => {
  const before=(await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json().totals;
  const issued=await control.inject({method:"POST",url:"/api/admin/task-tickets",headers:{cookie:adminCookie},payload:{label:"human",sourceSubtype:"human.manual",scenarioId:"compare",batchId:"default-human"}});
  expect(issued.statusCode).toBe(201);const id=issued.json().taskInstanceId;
  const second=await control.inject({method:"POST",url:"/api/admin/task-tickets",headers:{cookie:adminCookie},payload:{label:"human",sourceSubtype:"human.manual",scenarioId:"compare",batchId:"default-human",subjectId:"should-not-identify"}});
  expect(second.statusCode).toBe(201);
  const db=new DatabaseSync(path.join(directory,"data.sqlite"));
  try {for(const taskId of [id,second.json().taskInstanceId])expect(JSON.parse(String(db.prepare("SELECT data_json FROM tasks WHERE id=?").get(taskId)!.data_json)).subjectId).toBe("human");}finally{db.close();}
  const all=(await control.inject({url:"/api/admin/review/tasks?validation=all&sampleId=01-",headers:{cookie:adminCookie}})).json();
  expect(all.tasks.find((t:{id:string})=>t.id===id)).toBeUndefined();
  const invalid=(await control.inject({url:"/api/admin/review/tasks?validation=invalid&sampleId=01-",headers:{cookie:adminCookie}})).json();
  expect(invalid.tasks.find((t:{id:string})=>t.id===id)).toBeUndefined();expect(invalid.tasks.every((t:{isValid:boolean})=>!t.isValid)).toBe(true);
  const valid=(await control.inject({url:"/api/admin/review/tasks?validation=valid",headers:{cookie:adminCookie}})).json();
  expect(valid.tasks.every((t:{isValid:boolean})=>t.isValid)).toBe(true);expect(all.total).toBeGreaterThanOrEqual(invalid.total);
  expect((await control.inject({url:"/api/admin/review/tasks/"+id,headers:{cookie:adminCookie}})).statusCode).toBe(404);
  const summary=(await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json();expect(summary.totals).toEqual(before);
});


it("按签发数量为同一剧本创建独立的一次性访问链接", async () => {
  const batchId = "human-bulk-issuance";
  const payload = { label: "human", sourceSubtype: "human.manual", scenarioId: "purchase", batchId, targetQuantity: 2 };
  const url = "/api/admin/task-tickets";
  const headers = { cookie: adminCookie };
  expect((await control.inject({ method: "POST", url, payload: { ...payload, count: 3 } })).statusCode).toBe(401);
  for (const count of [0, 1.5, MAX_TASK_TICKET_COUNT + 1, "3", null]) {
    expect((await control.inject({ method: "POST", url, headers, payload: { ...payload, count } })).statusCode).toBe(400);
  }
  const issued = await control.inject({ method: "POST", url, headers, payload: { ...payload, count: 3 } });
  expect(issued.statusCode).toBe(201);
  const { tickets } = issued.json<{ tickets: TaskTicket[] }>();
  expect(tickets).toHaveLength(3);
  expect(new Set(tickets.map(ticket => ticket.url)).size).toBe(3);
  expect(new Set(tickets.map(ticket => ticket.taskInstanceId)).size).toBe(3);
  expect(new Set(tickets.map(ticket => ticket.expiresAt)).size).toBe(1);
  const db = new DatabaseSync(path.join(directory, "data.sqlite"), { readOnly: true });
  try {
    const taskIds = db.prepare("SELECT id FROM tasks WHERE batch_id=?").all(batchId).map(row => row.id);
    expect(new Set(taskIds)).toEqual(new Set(tickets.map(ticket => ticket.taskInstanceId)));
  } finally { db.close(); }
  for (const ticket of tickets) {
    expect(ticket.goal.targetQuantity).toBe(2);
    const claim = () => storefront.inject({
      method: "POST", url: "/api/claim", payload: { token: new URL(ticket.url).hash.slice(1) },
    });
    const claimed = await claim();
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toEqual({ claimed: true, redirectTo: "/task" });
    expect((await claim()).statusCode).toBe(410);
  }
});

it("管理员软删除隐藏全部读取入口且不物理删除原始数据",async()=>{
 const db=new DatabaseSync(path.join(directory,"data.sqlite"));
 try {
  const row=db.prepare("SELECT t.id,t.sample_id,s.id AS session_id FROM tasks t JOIN sessions s ON s.task_id=t.id WHERE t.is_valid=1 AND t.is_delete=0 LIMIT 1").get()!;
  const id=String(row.id),url=`/api/admin/review/tasks/${id}/delete`;
  const before=(await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json().totals.sessions;
  const raw=db.prepare("SELECT * FROM records WHERE task_id=? ORDER BY id").all(id);
  expect((await control.inject({method:"POST",url,payload:{}})).statusCode).toBe(401);
  expect((await control.inject({method:"POST",url,headers:{cookie:adminCookie},payload:{reason:"删除验收"}})).json()).toEqual({committed:true,isDelete:true});
  for(const endpoint of [`/api/admin/review/tasks/${id}`,`/api/admin/review/tasks/${id}/context`,`/api/admin/review/tasks/${id}/sessions/${row.session_id}/trajectory`,`/api/admin/review/samples/${row.sample_id}`])expect((await control.inject({url:endpoint,headers:{cookie:adminCookie}})).statusCode).toBe(404);
  expect((await control.inject({method:"POST",url:`/api/admin/tasks/${id}/verify`,headers:{cookie:adminCookie},payload:{}})).statusCode).toBe(404);
  expect((await control.inject({url:`/api/admin/review/tasks?validation=all&sampleId=${row.sample_id}`,headers:{cookie:adminCookie}})).json().total).toBe(0);
  expect((await control.inject({url:"/api/admin/summary",headers:{cookie:adminCookie}})).json().totals.sessions).toBe(before-1);
  expect(db.prepare("SELECT * FROM records WHERE task_id=? ORDER BY id").all(id)).toEqual(raw);
  expect((await control.inject({method:"POST",url,headers:{cookie:adminCookie},payload:{}})).statusCode).toBe(200);
 }finally{db.close();}
});


it.each([true,false])("人类未完成任务也确认真实关闭，完整序列=%s",async complete=>{
 const issued=await control.inject({method:"POST",url:"/api/admin/task-tickets",headers:{cookie:adminCookie},payload:{label:"human",sourceSubtype:"human.manual",scenarioId:"compare",batchId:"failed-task-close"}});
 expect(issued.statusCode).toBe(201);const taskId=issued.json().taskInstanceId;
 const claim=await storefront.inject({method:"POST",url:"/api/claim",payload:{token:new URL(issued.json().url).hash.slice(1)}});const humanCookie=cookie(claim,"tc_session");
 const enable=await storefront.inject({method:"POST",url:"/api/human-capture/enable",headers:{cookie:humanCookie},payload:{accepted:true}});const sessionId=enable.json().sessionId;
 await storefront.inject({url:"/",headers:{cookie:humanCookie,accept:"text/html"}});
 const capture={dataVersion:2,captureTransport:"human_page",expectedSessionId:sessionId};
 await storefront.inject({method:"POST",url:"/api/client-info",headers:{cookie:humanCookie},payload:{...capture,components:{},snapshotId:randomUUID()}});
 const finalSequence=complete?2:3;const doc=randomUUID();
 const events=[{id:randomUUID(),sequence:1,eventType:"page_activity",route:"/",clientTimestamp:new Date().toISOString(),payload:{documentId:doc,performanceNow:0,visibilityState:"visible",hasFocus:true}},
 {id:randomUUID(),sequence:finalSequence,eventType:"document_end",route:"/",clientTimestamp:new Date().toISOString(),payload:{documentId:doc,performanceNow:100,visibilityState:"visible",hasFocus:true,finalSequence,eventCount:finalSequence}}];
 const ack=await storefront.inject({method:"POST",url:"/api/events",headers:{cookie:humanCookie},payload:{...capture,batchId:randomUUID(),firstSequence:1,lastSequence:finalSequence,events,dropped:{capacity:0},pointerSampling:{documentId:doc,mode:"fixed_interval",intervalMs:100,frequencyHz:10,observed:0,timerTicks:1,sampled:0,skippedUnknownPosition:1,skippedHidden:0,delayedTicks:0}}});
 expect(ack.statusCode).toBe(200);expect(ack.json().accepted).toBe(2);
 const db=new DatabaseSync(path.join(directory,"data.sqlite"));
 try {
  expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE task_id=? AND kind='collection_completed'").get(taskId)?.n).toBe(complete?1:0);
  expect(db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(taskId)?.is_valid).toBe(0);
  if(complete){const v=JSON.parse(String(db.prepare("SELECT data_json FROM verdicts WHERE task_id=?").get(taskId)?.data_json));expect(v).toMatchObject({status:"incomplete",qualityPassed:true,checks:{three_distinct_products_with_dwell:false,collection_started_and_completed:true,duration_limit:true}});}
 }finally{db.close();}
});
