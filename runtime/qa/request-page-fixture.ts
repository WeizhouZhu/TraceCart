import {injectHumanCapture} from "../../data-platform/backend/request-linkage";
/** 仅供本机浏览器回归；不读正式数据库、不签票、不调用线上或模型网关。 */
import Fastify from "fastify";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { transformWithOxc } from "vite";
import { registerCollectionHooks } from "../../data-platform/backend/hooks";
import { normalizeTelemetryBatch } from "../../data-platform/backend/telemetry";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";

const app = Fastify({ logger: false });
const output = path.resolve("tmp/request-page-smoke");
await mkdir(output, { recursive: true });
const sessionId = randomUUID();
const session = { sessionId, collectionTaskId: "isolated-fixture", requestCount: 0 } as StoredSession;
const requests: unknown[] = [], events: unknown[] = [];
const eventIds = new Set<string>();
const strip = (s: string) => s.replace(/^import .*;\r?\n/gm, "").replace(/\bexport /g, "");
const context = strip(await readFile("contracts/browser-page.ts", "utf8"));
const client = strip(await readFile("commerce-platform/frontend/lib/api.ts", "utf8"));
const compiled = await transformWithOxc(`(()=>{${context}\n${client}\ninstallBrowserPageTracking();(globalThis as any).qaApi=api;})();`, "fixture.ts", { target: "es2022" });
registerCollectionHooks(app, { findCommerceSession: () => session,
  recordResearch: (_s, kind, data) => requests.push({ kind, data }), persistResearchSession: () => {},
  collectableRequest: p => p === "/" || p.startsWith("/api/store/"),
  now: () => new Date().toISOString(), hashIp: () => "fixture" });
app.addHook("onRequest", async (r: TraceRequest) => { r.traceSessionId = sessionId; });
app.get("/api/store/catalog", async () => { await new Promise(resolve=>setTimeout(resolve,200)); return {}; });
app.get("/", (r, reply) => {
  const human = (r.query as { human?: string }).human === "1";
  if ((r.query as {race?:string}).race) return reply.type("text/html").send(injectHumanCapture(`<html><head>
    <script>const humanSessionId=${JSON.stringify(sessionId)};const humanDataVersion=10;sessionStorage.setItem('human.active.'+humanSessionId,'1');</script>
    <script type="module" src="/early.js"></script></head><body></body></html>`));
  const bootstrap = human ? `<script>const humanSessionId=${JSON.stringify(sessionId)};const humanDataVersion=3;sessionStorage.setItem('human.active.'+humanSessionId,'1');</script><script src="/human.js"></script>` : "";
  return reply.type("text/html").send(`<html><head></head><body><button>fixture</button><script src="/fixture-client.js"></script>${bootstrap}</body></html>`);
});
app.get("/early.js", (_r,reply)=>reply.type("application/javascript").send(compiled.code+";qaApi.catalog()"));
app.get("/fixture-client.js", (_r, reply) => reply.type("application/javascript").send(compiled.code));
app.get("/api/human-capture/module.js",async (_r,reply)=>reply.type("application/javascript").send(await readFile("dist/human-capture.js","utf8")));
app.get("/human.js", async (_r, reply) => reply.type("application/javascript").send(await readFile("dist/human-capture.js", "utf8")));
app.get("/api/client-session", () => ({ sessionId, dataVersion: 3, paused: false, captureTransport: "extension" }));
app.post("/api/client-info", () => ({ accepted: true }));
app.post("/api/events", r => {
  const batch = normalizeTelemetryBatch(r.body);
  let accepted = 0, duplicateCount = 0;
  for (const event of batch.events) {
    if (eventIds.has(event.id)) { duplicateCount++; continue; }
    eventIds.add(event.id); events.push(event); accepted++;
  }
  return { committed: true, accepted, duplicateCount, rejectedCount: 0 };
});
app.get("/api/store/products/:slug", async r => {
  if ((r.params as { slug: string }).slug === "slow") await new Promise(resolve => setTimeout(resolve, 350));
  return { product: {} };
});
app.get("/api/store/cart", () => ({ items: [] }));
app.get("/qa/records", () => ({ requests, events }));
app.post("/qa/reset", () => { requests.length = 0; events.length = 0; eventIds.clear(); return { ok: true }; });
const origin = await app.listen({ port: 0, host: "127.0.0.1" });
await writeFile(path.join(output, "server.json"), JSON.stringify({ origin, sessionId }));
console.log(JSON.stringify({ origin, sessionId }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void app.close().then(() => process.exit()); });
