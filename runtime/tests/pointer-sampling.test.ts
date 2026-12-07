import { afterEach, expect, test, vi } from "vitest";

// 用可控时钟验证真实 SDK：事件只更新位置，静止也按时采样，不追补后台点。
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
test("pointer sampling is timer driven at 100ms and pauses without a valid visible position", async () => {
  const listeners = new Map<string, (event: any) => void>();
  const intervals = new Map<number, () => void>();
  const bodies: Blob[] = [];
  const doc = { visibilityState: "visible", hasFocus: () => true,
    addEventListener: (name: string, fn: (event: any) => void) => listeners.set(name, fn),
    elementFromPoint: () => null, documentElement: { scrollWidth: 800, scrollHeight: 600 } };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("window", { location: { pathname: "/", search: "" },
    innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
    addEventListener: () => {},
    setInterval: (fn: () => void, ms: number) => { intervals.set(ms, fn); return ms; },
    clearInterval: (ms: number) => intervals.delete(ms) });
  vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => {} });
  const sessionValues = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => sessionValues.get(key) ?? null,
    setItem: (key: string, value: string) => sessionValues.set(key, value) });
  vi.stubGlobal("fetch", async (url: string, options: { body: string }) => {
    if (url !== "/api/events") return { ok: true };
    const batch = JSON.parse(options.body);
    bodies.push(new Blob([options.body]));
    return { ok: true, json: async () => ({ committed: true, accepted: batch.events.length, duplicateCount: 0, rejectedCount: 0 }) };
  });
  vi.stubGlobal("navigator", { sendBeacon: (_url: string, body: Blob) => { bodies.push(body); return true; } });
  const sdk = await import("../../data-platform/sdk/telemetry");
  sdk.initTelemetry();
  expect(intervals.has(100)).toBe(true);
  const tick = intervals.get(100)!;
  tick(); // 未知位置不能生成坐标。
  const move = listeners.get("pointermove")!;
  const point = { clientX: 20, clientY: 30, target: null };
  move(point); move(point); move(point);
  tick(); tick(); tick(); // 无新事件时仍记录静止轨迹。
  doc.visibilityState = "hidden";
  tick();
  const finalized = await window.__tracecartFinalize!();
  expect(finalized.confirmed).toBe(true);
  expect(finalized.documents).toHaveLength(1);
  sdk.stopTelemetry();
  const events = (await Promise.all(bodies.map(async body => JSON.parse(await body.text()).events))).flat();
  const samples = events.filter(event => event.eventType === "pointer_move");
  const end = events.find(event => event.eventType === "document_end");
  expect(end.payload.finalSequence).toBe(end.sequence);
  expect(finalized.documents[0].eventCount).toBe(end.sequence);
  expect(samples).toHaveLength(3);
  expect(samples.map(event => event.payload.clientX)).toEqual([20, 20, 20]);
  expect(samples.every(event => event.payload.sampleIntervalMs === 100)).toBe(true);
  expect(samples.every(event => Number.isFinite(Date.parse(event.clientTimestamp)) && typeof event.payload.performanceNow === "number")).toBe(true);
  expect(intervals.size).toBe(0);
});
