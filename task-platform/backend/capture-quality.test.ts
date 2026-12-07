import { describe, expect, it } from "vitest";
import type { ResearchRecord } from "../../contracts/research";
import { captureQuality } from "./capture-quality";

function fixture(unknown = false): ResearchRecord[] {
  const row = (kind: string, data: Record<string, unknown>): ResearchRecord => ({ id: kind, taskId: "task", sessionId: "session", kind, occurredAt: "now", data });
  return [row("telemetry_batch", { firstSequence: 1, lastSequence: 2, pointerSamplingJson: JSON.stringify({ documentId: "doc", mode: "fixed_interval", intervalMs: 100, frequencyHz: 10, sampled: unknown ? 0 : 2, timerTicks: 2, skippedUnknownPosition: unknown ? 2 : 0, skippedHidden: 0, delayedTicks: 0 }), droppedJson: '{"capacity":0}' }),
    ...[1, 2].map(sequence => row("trajectory", { documentId: "doc", sequence, eventType: unknown ? "page_activity" : "pointer_move", payloadJson: "{}" }))];
}
describe("新版采集质量", () => {
  it("要求显式时钟覆盖，允许未知指针位置而不伪造轨迹", () => {
    expect(Object.values(captureQuality(fixture())).every(Boolean)).toBe(true);
    expect(Object.values(captureQuality(fixture(true))).every(Boolean)).toBe(true);
    expect(captureQuality([]).sampling_metadata).toBe(false);
  });
  it("缺少序列和元数据不算通过，重传不制造缺口", () => {
    const rows = fixture();
    expect(captureQuality([rows[0], rows[2]]).trajectory_sequence).toBe(false);
    expect(captureQuality([...rows, rows[2]]).trajectory_sequence).toBe(true);
    expect(captureQuality(rows.slice(1)).sampling_metadata).toBe(false);
  });
});
