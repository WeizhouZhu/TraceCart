import { afterEach, expect, test, vi } from "vitest";
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
test("fetch batches are serial, require a commit ack, and beacon remains unconfirmed", async () => {
  const intervals = new Map<number, () => void>();
  const requests: { body: any; resolve: (response: any) => void }[] = [];
  const storage = new Map<string, string>();
  const beacons: Blob[] = [];
  vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true,
    addEventListener: () => {}, elementFromPoint: () => null, documentElement: { scrollWidth: 800, scrollHeight: 600 } });
  vi.stubGlobal("window", { location: { pathname: "/", search: "" }, innerWidth: 800, innerHeight: 600,
    scrollX: 0, scrollY: 0, addEventListener: () => {},
    setInterval: (fn: () => void, ms: number) => { intervals.set(ms, fn); return ms; }, clearInterval: () => {} });
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal("navigator", { sendBeacon: (_url: string, body: Blob) => { beacons.push(body); return true; } });
  vi.stubGlobal("fetch", (url: string, options: { body: string }) => {
    if (url !== "/api/events") return Promise.resolve({ ok: true });
    return new Promise(resolve => requests.push({ body: JSON.parse(options.body), resolve }));
  });
  const sdk = await import("../../data-platform/sdk/telemetry");
  sdk.initTelemetry();
  const tick = intervals.get(1000)!;
  tick(); tick(); tick();
  expect(requests).toHaveLength(1); // 请求未结束时不能并发下一批。
  const ids = requests[0].body.events.map((event: any) => event.id);
  expect(requests[0].body.events.some((event: any) => event.eventType === "page_activity")).toBe(true);
  expect(requests[0].body.events.some((event: any) => event.eventType === "pointer_move")).toBe(false);
  requests[0].resolve({ ok: true, json: async () => ({ accepted: ids.length }) }); // 200仍不是提交确认。
  await settle(); tick();
  expect(requests).toHaveLength(2);
  expect(requests[1].body.events.slice(0, ids.length).map((event: any) => event.id)).toEqual(ids);
  sdk.stopTelemetry();
  const pendingBefore = JSON.parse(storage.get("store.pending")!).events;
  expect(pendingBefore.some((event: any) => event.id === ids[0])).toBe(true);
  expect(beacons).toHaveLength(1); // beacon true 不删除正在等待确认的事件。
  requests[1].resolve({ ok: true, json: async () => ({ committed: true, accepted: requests[1].body.events.length, duplicateCount: 0, rejectedCount: 0 }) });
  await settle();
  expect(storage.has("store.pending")).toBe(false);
});

test("large foreground batches avoid keepalive deadlock and closing beacons obey byte budgets", async () => {
  const intervals = new Map<number, () => void>();
  const requests: { bytes: number; keepalive?: boolean; body: any; resolve: (value: any) => void }[] = [];
  const beacons: Blob[] = [];
  const storage = new Map<string, string>();
  vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true,
    addEventListener: () => {}, elementFromPoint: () => null, documentElement: { scrollWidth: 800, scrollHeight: 600 } });
  vi.stubGlobal("window", { location: { pathname: "/", search: "" }, innerWidth: 800, innerHeight: 600,
    scrollX: 0, scrollY: 0, addEventListener: () => {},
    setInterval: (fn: () => void, ms: number) => { intervals.set(ms, fn); return ms; }, clearInterval: () => {} });
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal("navigator", { sendBeacon: (_url: string, body: Blob) => { beacons.push(body); return true; } });
  vi.stubGlobal("fetch", (url: string, options: { body: string; keepalive?: boolean }) => {
    if (url !== "/api/events") return Promise.resolve({ ok: true });
    return new Promise(resolve => requests.push({ bytes: new Blob([options.body]).size, keepalive: options.keepalive, body: JSON.parse(options.body), resolve }));
  });
  const sdk = await import("../../data-platform/sdk/telemetry");
  sdk.initTelemetry();
  for (let i = 0; i < 110; i++) sdk.trackBusiness("burst", { padding: "中".repeat(2000) });
  expect(requests).toHaveLength(1);
  expect(requests[0].bytes).toBeGreaterThan(64 * 1024);
  expect(requests[0].bytes).toBeLessThanOrEqual(512 * 1024);
  expect(requests[0].keepalive).not.toBe(true);
  sdk.stopTelemetry();
  expect(beacons.length).toBeGreaterThan(0);
  expect(beacons.every(blob => blob.size <= 48 * 1024)).toBe(true);
  expect(beacons.reduce((sum, blob) => sum + blob.size, 0)).toBeLessThanOrEqual(60 * 1024);
  requests[0].resolve({ ok: true, json: async () => ({ committed: true, accepted: requests[0].body.events.length, duplicateCount: 0, rejectedCount: 0 }) });
  await settle();
  expect(JSON.parse(storage.get("store.pending")!).events.length).toBeGreaterThan(0);
});

test("human pagehide sends a standalone end marker before a large unfinished upload", async () => {
  const listeners = new Map<string, (event: { persisted: boolean }) => void>();
  const beacons: Blob[] = [];
  vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true, addEventListener: () => {} });
  vi.stubGlobal("window", { location: { pathname: "/", search: "" }, scrollX: 0, scrollY: 0,
    addEventListener: (event: string, callback: (event: { persisted: boolean }) => void) => listeners.set(event, callback),
    setInterval: () => 1, clearInterval: () => {} });
  vi.stubGlobal("navigator", { sendBeacon: (_url: string, body: Blob) => { beacons.push(body); return true; } });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const sdk = await import("../../data-platform/sdk/telemetry");
  sdk.initTelemetry(true);
  for (let i = 0; i < 110; i++) sdk.trackBusiness("burst", { padding: "中".repeat(2000) });
  listeners.get("beforeunload")!({ persisted: false });
  expect(beacons).toHaveLength(0);
  listeners.get("pagehide")!({ persisted: false });
  const batches = await Promise.all(beacons.map(async blob => JSON.parse(await blob.text())));
  expect(batches.length).toBeGreaterThan(1);
  expect(batches[0].events).toEqual([expect.objectContaining({ sequence: 114, eventType: "document_end",
    payload: expect.objectContaining({ finalSequence: 114, priorityClose: true }) })]);
  // First 20 events already have a foreground fetch. Send never-attempted events first.
  expect(batches[1].events[0].sequence).toBe(21);
  expect(beacons.reduce((sum, blob) => sum + blob.size, 0)).toBeLessThanOrEqual(60 * 1024);
});
