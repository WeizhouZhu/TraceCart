import { describe, expect, it } from "vitest";
import { eventDataset, normalizeBrowserSnapshot, normalizeTelemetryBatch } from "./telemetry";

describe("telemetry ingestion", () => {
  it("sanitizes event payloads and removes sensitive keys", () => {
    const batch = normalizeTelemetryBatch({
      batchId: "batch-1", pageViewId: "page-1", schemaVersion: 2,
      events: [{ id: "e1", pageViewId: "page-1", sequence: 1, eventType: "input", clientTimestamp: "2026-01-01T00:00:00Z", route: "/", payload: { value: "secret", password: "secret", valueLength: 6 } }],
    });
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0].payload).toEqual({ valueLength: 6 });
  });

  it("bounds batch size", () => {
    const events = Array.from({ length: 300 }, (_, sequence) => ({ id: `e-${sequence}`, sequence, eventType: "click", clientTimestamp: "now", route: "/", payload: {} }));
    expect(normalizeTelemetryBatch({ events }).events).toHaveLength(250);
  });

  it("keeps only validated sampling measurements and distinguishes zero from missing", () => {
    const pointerSampling = { documentId: "document-1", minIntervalMs: 50, observed: 0, sampled: 0 };
    expect(normalizeTelemetryBatch({ pointerSampling: { ...pointerSampling, label: "script" } }).pointerSampling).toEqual(pointerSampling);
    expect(normalizeTelemetryBatch({}).pointerSampling).toBeUndefined();
    expect(normalizeTelemetryBatch({ pointerSampling: { ...pointerSampling, observed: null } }).pointerSampling).toBeUndefined();
    expect(normalizeTelemetryBatch({ pointerSampling: { ...pointerSampling, sampled: 1 } }).pointerSampling).toBeUndefined();
  });

  it("normalizes bounded browser snapshots", () => {
    expect(normalizeBrowserSnapshot({ snapshotId: "s1", pageViewId: "p1", schemaVersion: 2, components: { navigator: { webdriver: false } } })).toEqual({
      snapshotId: "s1", pageViewId: "p1", clientTimestamp: "", dataVersion: 2,
      componentsJson: JSON.stringify({ navigator: { webdriver: false } }),
    });
  });

  it("keeps raw event families separate without feature engineering", () => {
    expect(eventDataset("pointer_move")).toBe("interaction");
    expect(eventDataset("page_view")).toBe("page");
    expect(eventDataset("network_request")).toBe("network");
    expect(eventDataset("business_action")).toBe("business");
    expect(eventDataset("long_task")).toBe("performance");
  });
});

// 新定时采样必须允许静止点多于输入事件；旧结构仍可读取。
it("preserves fixed 10Hz quality counters without an observed>=sampled restriction", () => {
  const pointerSampling = { documentId: "doc", mode: "fixed_interval", intervalMs: 100, frequencyHz: 10,
    observed: 1, sampled: 10, timerTicks: 12, skippedUnknownPosition: 1, skippedHidden: 1, delayedTicks: 0, maxTickGapMs: 101 };
  expect(normalizeTelemetryBatch({ pointerSampling }).pointerSampling).toEqual(pointerSampling);
  expect(normalizeTelemetryBatch({ pointerSampling: { ...pointerSampling, intervalMs: 50 } }).pointerSampling).toBeUndefined();
});
