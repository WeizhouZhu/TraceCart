import { expect, test } from "vitest";
import { eventMonotonicMs, pointerCaptureAudit } from "./pointer-audit";

const batch = (sampled = 0, unknown = 3, hidden = 0) => ({ sessionId: "s", droppedJson: '{"capacity":0}',
  pointerSamplingJson: JSON.stringify({ documentId: "d", mode: "fixed_interval", sampled, observed: sampled ? 1 : 0,
    timerTicks: sampled + unknown + hidden, skippedUnknownPosition: unknown, skippedHidden: hidden }) });
const event = (sequence: number, eventType: string, payload = {}) => ({ sessionId: "s", sequence, eventType,
  clientTimestamp: "2026-12-02T00:00:00Z", payloadJson: JSON.stringify({ documentId: "d", ...payload }) });
const end = (sequence: number) => event(sequence, "document_end", { finalSequence: sequence, eventCount: sequence });

test("无可用位置与缺失遥测不能合并为零鼠标轨迹", () => {
  expect(pointerCaptureAudit(["s"], [end(1)], [batch()])[0]).toMatchObject({ capture_state: "collector_active_no_position", unknown_position_ticks: 3, timestamp_state: "no_samples" });
  expect(pointerCaptureAudit(["s"], [], [batch()])[0].capture_state).toBe("capture_incomplete");
  expect(pointerCaptureAudit(["s"], [], [])[0].capture_state).toBe("collector_not_observed");
  expect(pointerCaptureAudit(["s"], [end(1)], [batch(0, 0, 3)])[0].capture_state).toBe("sampling_hidden");
});

test("实际采样间隔来自逐点时间戳，不按100ms配置补造；缺序号判不完整", () => {
  const points = [event(1, "pointer_move", { performanceNow: 100 }), event(2, "pointer_move", { performanceNow: 217 }), event(3, "pointer_move", { performanceNow: 419 })];
  expect(pointerCaptureAudit(["s"], [...points, end(4)], [batch(3, 0)])[0]).toMatchObject({ capture_state: "samples_observed", timestamp_state: "observed", measured_min_interval_ms: 117, measured_max_interval_ms: 202, measured_mean_interval_ms: 159.5 });
  expect(pointerCaptureAudit(["s"], [points[0], points[2], end(4)], [batch(3, 0)])[0].capture_state).toBe("capture_incomplete");
  expect(eventMonotonicMs('{"performanceNow":217}')).toBe(217);
  expect(eventMonotonicMs('{"performanceNow":"100"}')).toBeUndefined();
});

test("采样时间缺失不能用配置填充，队列丢弃不能标正常", () => {
  const events = [event(1, "pointer_move"), end(2)];
  expect(pointerCaptureAudit(["s"], events, [batch(1, 0)])[0]).toMatchObject({ timestamp_state: "missing_or_invalid", measured_mean_interval_ms: undefined });
  expect(pointerCaptureAudit(["s"], events, [{ ...batch(1, 0), droppedJson: '{"capacity":1}' }])[0].capture_state).toBe("capture_incomplete");
});
