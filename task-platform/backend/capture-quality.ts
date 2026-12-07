import type { ResearchRecord } from "../../contracts/research";

/** 只用于新版浏览器契约；无指针位置是可解释的能力边界，不能当成漏采。 */
export function captureQuality(records: ResearchRecord[]): Record<string, boolean> {
  const documents = new Map<string, Record<string, unknown>>();
  const sequences = new Map<string, Set<number>>();
  const pointers = new Map<string, Set<number>>();
  const declaredLast = new Map<string, number>();
  let metadataValid = true;
  let noDrops = true;
  for (const row of records) {
    if (row.kind === "telemetry_batch") {
      let sampling: Record<string, unknown> | undefined;
      try { sampling = JSON.parse(String(row.data.pointerSamplingJson ?? "null")); } catch { metadataValid = false; }
      if (!sampling || sampling.mode !== "fixed_interval" || sampling.intervalMs !== 100 || sampling.frequencyHz !== 10
        || typeof sampling.documentId !== "string") { metadataValid = false; continue; }
      const counters = ["sampled", "timerTicks", "skippedUnknownPosition", "skippedHidden", "delayedTicks"];
      if (counters.some((key) => !Number.isSafeInteger(sampling[key]) || Number(sampling[key]) < 0)
        || Number(sampling.sampled) + Number(sampling.skippedUnknownPosition) + Number(sampling.skippedHidden) !== sampling.timerTicks) metadataValid = false;
      const key = `${row.sessionId}:${sampling.documentId}`;
      const first = Number(row.data.firstSequence), last = Number(row.data.lastSequence);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) metadataValid = false;
      else declaredLast.set(key, Math.max(declaredLast.get(key) ?? 0, last));
      if (!documents.has(key) || Number(documents.get(key)!.timerTicks) < Number(sampling.timerTicks)) documents.set(key, sampling);
      let dropped: Record<string, unknown> | undefined;
      try { dropped = JSON.parse(String(row.data.droppedJson ?? "null")); } catch { noDrops = false; }
      if (!dropped || typeof dropped.capacity !== "number" || dropped.capacity !== 0) noDrops = false;
    }
    if (row.kind !== "trajectory") continue;
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(String(row.data.payloadJson ?? "{}")); } catch { metadataValid = false; }
    const documentId = row.data.documentId ?? payload.documentId;
    const sequence = row.data.sequence;
    if (typeof documentId !== "string" || !Number.isSafeInteger(sequence) || Number(sequence) < 1) { metadataValid = false; continue; }
    const key = `${row.sessionId}:${documentId}`;
    const seen = sequences.get(key) ?? new Set<number>();
    seen.add(Number(sequence)); sequences.set(key, seen);
    if (row.data.eventType === "pointer_move") {
      const samples = pointers.get(key) ?? new Set<number>();
      samples.add(Number(sequence)); pointers.set(key, samples);
    }
  }
  // 序号从1开始；去重重传不算丢失，缺少头部或中间任一事件均不能算完整。
  const sequenceComplete = sequences.size > 0 && [...sequences.entries()].every(([key, seen]) =>
    documents.has(key) && [...seen].reduce((maximum, value) => Math.max(maximum, value), 0) === seen.size && seen.has(1) && declaredLast.get(key) === seen.size);
  const ticksObserved = documents.size > 0 && [...documents.values()].some((item) => Number(item.timerTicks) > 0);
  return {
    sampling_metadata: metadataValid && ticksObserved,
    trajectory_sequence: sequenceComplete,
    queue_capacity: noDrops && documents.size > 0,
    // 明确登记未知位置/隐藏跳过后，剩余有效时钟应按声明产生样本。
    sampling_coverage: metadataValid && ticksObserved && [...documents.entries()].every(([key, item]) => sequences.has(key)
      && (pointers.get(key)?.size ?? 0) === Number(item.sampled)
      && Number(item.sampled) + Number(item.skippedUnknownPosition) + Number(item.skippedHidden) === item.timerTicks),
  };
}
