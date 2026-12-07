import { DATA_VERSION } from "../../contracts/data-version";
// 采集服务只规范化与过滤上报数据；不签发任务，也不决定任务是否完成。
// 限制深度、长度和字段数量，并剔除凭据、剪贴板正文与原始输入值。
function safeValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return null;
  if (value == null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 2_000);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => safeValue(item, depth + 1));
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 100)) {
      if (/password|authorization|cookie|token|clipboardText|rawText|value$/i.test(key)) continue;
      output[key.slice(0, 80)] = safeValue(item, depth + 1);
    }
    return output;
  }
  return null;
}

function text(value: unknown, max = 200) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "";
}
function integer(value: unknown, fallback = 0) {
  const result = Number(value);
  return Number.isInteger(result) && result >= 0 ? result : fallback;
}

function normalizePointerSampling(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const fields = input as Record<string, unknown>;
  const { documentId, minIntervalMs, observed, sampled } = fields;
  const id = text(documentId, 100);
  if (!id || typeof observed !== "number" || !Number.isSafeInteger(observed) || observed < 0
    || typeof sampled !== "number" || !Number.isSafeInteger(sampled) || sampled < 0) return undefined;
  if (fields.mode === "fixed_interval") {
    // 静止时同一个真实位置会被多次采样，sampled 可以大于输入事件 observed。
    if (fields.intervalMs !== 100 || fields.frequencyHz !== 10) return undefined;
    const quality: Record<string, number> = {};
    for (const key of ["timerTicks", "skippedUnknownPosition", "skippedHidden", "delayedTicks", "maxTickGapMs"]) {
      const value = fields[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) quality[key] = value;
    }
    return { documentId: id, mode: "fixed_interval", intervalMs: 100, frequencyHz: 10, observed, sampled, ...quality };
  }
  // 兼容旧采集器元数据，不重写已采样本。
  if (typeof minIntervalMs !== "number" || !Number.isInteger(minIntervalMs) || minIntervalMs < 1
    || minIntervalMs > 60_000 || observed < sampled) return undefined;
  return { documentId: id, minIntervalMs, observed, sampled };
}

export interface NormalizedTelemetryEvent {
  id: string;
  pageViewId: string;
  sequence: number;
  eventType: string;
  clientTimestamp: string;
  route: string;
  payload: Record<string, unknown>;
}

/** 保留既有批次结构和累计采样计数；缺失字段不补造观测结果。 */
export function normalizeTelemetryBatch(input: unknown) {
  const body = typeof input === "object" && input ? input as Record<string, unknown> : {};
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, 250) : [];
  const events: NormalizedTelemetryEvent[] = [];
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== "object") continue;
    const event = raw as Record<string, unknown>;
    const eventType = text(event.eventType, 80);
    const route = text(event.route, 500);
    if (!eventType || !route) continue;
    const payload = safeValue(event.payload) as Record<string, unknown> | null;
    events.push({
      id: text(event.id, 100), pageViewId: text(event.pageViewId ?? body.pageViewId, 100),
      sequence: integer(event.sequence), eventType, clientTimestamp: text(event.clientTimestamp, 80),
      route, payload: payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {},
    });
  }
  const dropped = safeValue(body.dropped) as Record<string, unknown> | null;
  return {
    batchId: text(body.batchId, 100), pageViewId: text(body.pageViewId, 100),
    batchSequence: integer(body.batchSequence), firstSequence: integer(body.firstSequence), lastSequence: integer(body.lastSequence),
    dataVersion: DATA_VERSION,
    sentAt: text(body.sentAt, 80), retryCount: integer(body.retryCount),
    pointerSampling: normalizePointerSampling(body.pointerSampling),
    delivery: body.delivery && typeof body.delivery === "object" ? {
      transport: (body.delivery as Record<string, unknown>).transport === "beacon" ? "beacon" : "fetch",
      unconfirmedBeaconAttempts: integer((body.delivery as Record<string, unknown>).unconfirmedBeaconAttempts),
    } : undefined,
    dropped: dropped && typeof dropped === "object" && !Array.isArray(dropped) ? dropped : {}, events,
  };
}

export function normalizeBrowserSnapshot(input: unknown) {
  if (!input || typeof input !== "object") return undefined;
  const body = input as Record<string, unknown>;
  const components = safeValue(body.components);
  if (!components || typeof components !== "object" || Array.isArray(components)) return undefined;
  const componentsJson = JSON.stringify(components);
  if (componentsJson.length > 256_000) return undefined;
  return {
    snapshotId: text(body.snapshotId, 100), pageViewId: text(body.pageViewId, 100),
    clientTimestamp: text(body.clientTimestamp, 80), dataVersion: DATA_VERSION, componentsJson,
  };
}

const PAGE_EVENTS = new Set(["page_activity", "client_ready", "telemetry_ready", "page_view", "route_leave", "page_show", "page_hide", "page_leave", "visibility_change", "window_focus", "window_blur", "viewport_resize", "network_online", "network_offline"]);
const PERFORMANCE_EVENTS = new Set(["navigation_timing", "long_task", "client_error", "unhandled_rejection", "client_component_error", "collector_error"]);
export function eventDataset(eventType: string) {
  if (eventType === "business_action") return "business";
  if (eventType === "network_request") return "network";
  if (PAGE_EVENTS.has(eventType)) return "page";
  if (PERFORMANCE_EVENTS.has(eventType)) return "performance";
  return "interaction";
}
