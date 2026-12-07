/** 防御方根据已入库证据解释零轨迹；不补点、不把采样抖动作为采集门禁。 */
interface AuditEvent {
  sessionId: string; sequence: number; eventType: string; clientTimestamp: string; payloadJson: string;
}
interface AuditBatch { sessionId: string; pointerSamplingJson?: string; droppedJson: string }
function object(text: string | undefined): Record<string, any> {
  try { const value = JSON.parse(text ?? "null"); return value && typeof value === "object" ? value : {}; }
  catch { return {}; }
}

export function eventMonotonicMs(payloadJson: string): number | undefined {
  const value = object(payloadJson).performanceNow;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function pointerCaptureAudit(sessionIds: string[], events: AuditEvent[], batches: AuditBatch[]) {
  const docs = new Map<string, { sessionId: string; documentId: string; events: AuditEvent[]; sampling?: Record<string, any>; drops: number }>();
  const get = (sessionId: string, documentId: string) => {
    const key = `${sessionId}:${documentId}`;
    if (!docs.has(key)) docs.set(key, { sessionId, documentId, events: [], drops: 0 });
    return docs.get(key)!;
  };
  for (const batch of batches) {
    const sampling = object(batch.pointerSamplingJson);
    if (typeof sampling.documentId !== "string") continue;
    const doc = get(batch.sessionId, sampling.documentId);
    if (!doc.sampling || sampling.timerTicks >= doc.sampling.timerTicks) doc.sampling = sampling;
    doc.drops = Math.max(doc.drops, Number(object(batch.droppedJson).capacity) || 0);
  }
  for (const event of events) {
    const payload = object(event.payloadJson);
    if (typeof payload.documentId === "string") get(event.sessionId, payload.documentId).events.push(event);
  }
  const observedSessions = new Set([...docs.values()].map(doc => doc.sessionId));
  for (const sessionId of sessionIds) if (!observedSessions.has(sessionId)) get(sessionId, "");
  return [...docs.values()].map(doc => {
    const ordered = [...doc.events].sort((a, b) => a.sequence - b.sequence);
    const pointers = ordered.filter(event => event.eventType === "pointer_move");
    const end = ordered.find(event => event.eventType === "document_end");
    const endPayload = object(end?.payloadJson);
    const sequences = new Set(ordered.map(event => event.sequence));
    const complete = Boolean(end && end.sequence === endPayload.finalSequence
      && end.sequence === endPayload.eventCount && sequences.size === end.sequence
      && sequences.has(1) && [...sequences].reduce((a, b) => Math.max(a, b), 0) === end.sequence);
    const s = doc.sampling;
    const metadata = s?.mode === "fixed_interval" && ["timerTicks", "sampled", "skippedUnknownPosition", "skippedHidden", "observed"]
      .every(key => Number.isSafeInteger(s[key]) && s[key] >= 0)
      && s.sampled + s.skippedUnknownPosition + s.skippedHidden === s.timerTicks;
    let state = "unknown";
    if (!ordered.length && !s) state = "collector_not_observed";
    else if (!complete || doc.drops > 0 || (metadata && pointers.length !== s!.sampled)) state = "capture_incomplete";
    else if (metadata && s!.timerTicks > 0) {
      if (pointers.length) state = "samples_observed";
      else if (s!.skippedHidden === s!.timerTicks) state = "sampling_hidden";
      else state = "collector_active_no_position";
    }
    // 每个间隔来自真实单调时间戳；不能用声明的100ms代替缺失的时间。
    const times = pointers.map(event => object(event.payloadJson).performanceNow);
    const validTimes = pointers.length > 0 && times.every((time, index) => typeof time === "number" && Number.isFinite(time)
      && time >= 0 && (index === 0 || time >= times[index - 1]))
      && pointers.every(event => Number.isFinite(Date.parse(event.clientTimestamp)));
    const intervals = validTimes ? times.slice(1).map((time, index) => time - times[index]) : [];
    return {
      session_id: doc.sessionId, document_id: doc.documentId || undefined, capture_state: state,
      document_end_received: Boolean(end), sequence_complete: complete, pointer_samples: pointers.length,
      timer_ticks: metadata ? s!.timerTicks : undefined, observed_pointer_moves: metadata ? s!.observed : undefined,
      unknown_position_ticks: metadata ? s!.skippedUnknownPosition : undefined,
      hidden_ticks: metadata ? s!.skippedHidden : undefined, dropped_capacity: doc.drops,
      timestamp_state: !pointers.length ? "no_samples" : validTimes ? "observed" : "missing_or_invalid",
      measured_min_interval_ms: intervals.length ? intervals.reduce((a, b) => Math.min(a, b)) : undefined,
      measured_max_interval_ms: intervals.length ? intervals.reduce((a, b) => Math.max(a, b)) : undefined,
      measured_mean_interval_ms: intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : undefined,
    };
  });
}
