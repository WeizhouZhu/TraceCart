import { afterEach, expect, test, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

test("SDK records the frozen request page, lifecycle phases and navigation links without forwarding arbitrary page data", async () => {
  const attributes = new Map<string, string>();
  const batches: any[] = [];
  const location = { pathname: "/product/a", search: "" };
  const target = new EventTarget();
  class PageEvent extends Event { constructor(type: string, public init: { detail: string }) { super(type); } get detail() { return this.init.detail; } }
  vi.stubGlobal("CustomEvent", PageEvent);
  vi.stubGlobal("window", { location, innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
    addEventListener: target.addEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target),
    setInterval: () => 1, clearInterval: () => {} });
  vi.stubGlobal("document", { title: "Store", visibilityState: "visible", hasFocus: () => true,
    addEventListener: () => {}, querySelector: () => null,
    documentElement: { scrollWidth: 800, scrollHeight: 600,
      getAttribute: (k: string) => attributes.get(k), setAttribute: (k: string, v: string) => attributes.set(k, v) } });
  vi.stubGlobal("navigator", { sendBeacon: (_u: string, body: Blob) => { void body.text().then(s => batches.push(JSON.parse(s))); return true; } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/events") { const body = JSON.parse(String(init.body)); batches.push(body);
      return { ok: true, json: async () => ({ committed: true, accepted: body.events.length, duplicateCount: 0, rejectedCount: 0 }) }; }
    return { ok: true };
  });
  const sdk = await import("../../data-platform/sdk/telemetry");
  expect(attributes.size).toBe(0); // document_start 导入不得抢先创建与 HTML 种子冲突的身份。
  const context = await import("../../contracts/browser-page");
  sdk.trackPageView(location.pathname);
  sdk.initTelemetry();
  const a = context.startBrowserRequest();
  context.publishBrowserNetwork(a, { phase: "start", method: "GET", requestPath: "/api/store/products/a" });
  location.pathname = "/cart";
  const b = context.startBrowserRequest();
  context.publishBrowserNetwork(b, { phase: "error", method: "GET", requestPath: "/api/store/cart", errorType: "TypeError" });
  context.publishBrowserNetwork(a, { phase: "response", method: "GET", requestPath: "/api/store/products/a", statusCode: 200 });
  sdk.trackNetwork({ ...a, phase: "start", method: "GET", requestPath: "/api/store/cart", cookie: "secret", actor: "ai.visual_gui" });
  sdk.stopTelemetry();
  for (let i = 0; i < 40; i++) await Promise.resolve();
  const events = batches.flatMap(b => b.events);
  const network = events.filter(e => e.eventType === "network_request");
  expect(network.find(e => e.payload.phase === "response")).toMatchObject({ pageViewId: a.pageViewId, route: "/product/a",
    payload: { documentId: a.documentId, clientRequestId: a.clientRequestId, pageViewId: a.pageViewId } });
  expect(network.find(e => e.payload.phase === "error").pageViewId).toBe(b.pageViewId);
  expect(events.find(e => e.eventType === "page_view" && e.pageViewId === b.pageViewId).payload.previousPageViewId).toBe(a.pageViewId);
  expect(JSON.stringify(network)).not.toMatch(/secret|ai.visual_gui|cookie/);
});
