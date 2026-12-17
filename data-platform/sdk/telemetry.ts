import type { TelemetryEvent } from "../../contracts/types";
import { DATA_VERSION, POINTER_SAMPLE_INTERVAL_MS } from "../../contracts/data-version";
import { createId } from "../../contracts/id";
import { collectBrowserSnapshot } from "./fingerprint";
import { browserPageContext, BROWSER_CONTEXT_EVENT, BROWSER_NETWORK_EVENT } from "../../contracts/browser-page";

// 每份文档独立编号；页面仍向现有同源接口上报，不增加跨平台网络调用。
// 扩展在 document_start 加载时 HTML 种子尚未解析；身份必须延后到实际启用采集。
let documentId = "";
let pageViewId = "";
function ensurePageContext() {
  const context = browserPageContext();
  documentId ||= context.documentId;
  pageViewId ||= context.pageViewId;
  return context;
}
let currentRoute = "";
const MAX_QUEUE = 2_000;
let sequence = 0;
let batchSequence = 0;
let queue: TelemetryEvent[] = [];
let initialized = false;
let humanDelivery = false;
let capturePaused = false;
let captureDataVersion = DATA_VERSION;
let latestPointer: PointerEvent | null = null;
let pointerTimer: number | undefined;
let previousSample: { x: number; y: number } | null = null;
let lastScrollAt = 0;
let timer: number | undefined;
let droppedPointerMoves = 0;
let observedPointerMoves = 0;
let sampledPointerMoves = 0;
let timerTicks = 0;
let skippedUnknownPosition = 0;
let skippedHidden = 0;
let delayedTicks = 0;
let maxTickGapMs = 0;
let previousTickAt: number | null = null;
let droppedScrollEvents = 0;
let droppedCapacity = 0;
let retryCount = 0;
let inFlight: TelemetryEvent[] | null = null;
let unconfirmedBeaconAttempts = 0;
let inFlightCompletion: Promise<void> = Promise.resolve();
let resolveFlight: (() => void) | undefined;
let documentEnded = false;
interface DocumentManifest { documentId: string; finalSequence: number; eventCount: number }
declare global { interface Window { __tracecartFinalize?: () => Promise<{ confirmed: boolean; documents: DocumentManifest[] }> } }
function documentManifests(): DocumentManifest[] {
  try { return JSON.parse(sessionStorage.getItem("store.documents") ?? "[]") as DocumentManifest[]; } catch { return []; }
}
function endDocument(prioritizeClose = false) {
  if (capturePaused || documentEnded) return;
  documentEnded = true;
  if (timer) window.clearInterval(timer);
  if (pointerTimer) window.clearInterval(pointerTimer);
  add("document_end", { finalSequence: sequence + 1, eventCount: sequence + 1,
    ...(prioritizeClose && { priorityClose: true }) });
  const documents = documentManifests().filter(doc => doc.documentId !== documentId);
  documents.push({ documentId, finalSequence: sequence, eventCount: sequence });
  try { sessionStorage.setItem("store.documents", JSON.stringify(documents)); } catch { /* 服务端仍逐文档校对实际事件。 */ }
  return documents;
}

/** 仅由可信编排后置调用；模型不需要执行采集动作或等待命令。 */
async function finalizeTelemetry() {
  const documents = endDocument() ?? documentManifests();
  await inFlightCompletion;
  while (queue.length) {
    await flush();
    if (retryCount) return { confirmed: false, documents };
  }
  return { confirmed: !capturePaused, documents };
}

// 只记录目标结构和长度等必要信息，不读取输入内容、密码或支付资料。
function safeTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return {};
  const tracked = target.closest<HTMLElement>("[data-ui-id]");
  const masked = target.closest("[data-private], input[type=password], [autocomplete=cc-number], [autocomplete=cc-csc]");
  const rectangle = target.getBoundingClientRect();
  return {
    trackId: tracked?.dataset.uiId ?? null,
    tag: target.tagName,
    role: target.getAttribute("role"),
    inputType: target instanceof HTMLInputElement ? target.type : null,
    editable: target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement,
    disabled: "disabled" in target ? Boolean((target as HTMLButtonElement).disabled) : false,
    masked: Boolean(masked),
    domDepth: (() => { let depth = 0; let node: HTMLElement | null = target; while (node && depth < 64) { depth += 1; node = node.parentElement; } return depth; })(),
    bounds: {
      x: Math.round(rectangle.x), y: Math.round(rectangle.y),
      width: Math.round(rectangle.width), height: Math.round(rectangle.height),
    },
  };
}

function add(eventType: string, payload: Record<string, unknown> = {}, origin?: { pageViewId: string; route: string }) {
  if (capturePaused || (documentEnded && eventType !== "document_end")) return;
  if (queue.length >= MAX_QUEUE) {
    queue.shift();
    droppedCapacity += 1;
  }
  queue.push({
    id: createId(),
    pageViewId: origin?.pageViewId ?? pageViewId,
    sequence: ++sequence,
    eventType,
    clientTimestamp: new Date().toISOString(),
    route: origin?.route ?? window.location.pathname + window.location.search,
    payload: { documentId, performanceNow: performance.now(), visibilityState: document.visibilityState, hasFocus: document.hasFocus(), ...payload },
  });
  if (!documentEnded && queue.length >= (humanDelivery ? 20 : 100)) void flush();
}

async function flush(useBeacon = false, prioritizeClose = false) {
  if (capturePaused) return;
  // 正常提交串行化；生命周期 beacon 可以重复发送未确认事件，由服务端事件ID幂等。
  if (!useBeacon && inFlight) { await inFlightCompletion; return; }
  const events = useBeacon ? [...(inFlight ?? []), ...queue].slice(0, 100) : queue.splice(0, 100);
  if (!events.length) return;
  if (!useBeacon) {
    inFlight = events;
    inFlightCompletion = new Promise<void>(resolve => { resolveFlight = resolve; });
  }
  let body = JSON.stringify({
    batchId: createId(), pageViewId, batchSequence: ++batchSequence,
    firstSequence: events[0]?.sequence ?? 0, lastSequence: events.at(-1)?.sequence ?? 0,
    dataVersion: captureDataVersion,
    sentAt: new Date().toISOString(), retryCount,
    delivery: { transport: useBeacon ? "beacon" : "fetch", unconfirmedBeaconAttempts },
    pointerSampling: { documentId, mode: "fixed_interval", intervalMs: POINTER_SAMPLE_INTERVAL_MS, frequencyHz: 10,
      observed: observedPointerMoves, sampled: sampledPointerMoves,
      timerTicks, skippedUnknownPosition, skippedHidden, delayedTicks, maxTickGapMs },
    dropped: { pointerMove: droppedPointerMoves, scroll: droppedScrollEvents, capacity: droppedCapacity },
    events,
  });
  if (!useBeacon) {
    // 前台普通fetch不占keepalive的64KiB预算；另限批次字节数以避开服务端bodyLimit。
    while (new Blob([body]).size > 512 * 1024 && events.length > 1) {
      const overflow = events.splice(Math.ceil(events.length / 2));
      queue = [...overflow, ...queue];
      const template = JSON.parse(body);
      body = JSON.stringify({ ...template, events,
        firstSequence: events[0]?.sequence ?? 0, lastSequence: events.at(-1)?.sequence ?? 0 });
    }
  }
  if (useBeacon) {
    // true 只表示浏览器接收发送任务，不代表服务端提交；不删队列、不清重试状态。
    unconfirmedBeaconAttempts += 1;
    // 关闭时分批尽力发送全部未确认事件；每片稳定eventId，服务端只认可实际完整落库。
    const pending = prioritizeClose ? [...queue, ...(inFlight ?? [])] : [...(inFlight ?? []), ...queue];
    const terminal = prioritizeClose ? pending.find(event => event.eventType === "document_end"
      && event.payload?.documentId === documentId) : undefined;
    const outstanding = terminal ? [terminal, ...pending.filter(event => event !== terminal)] : pending;
    const template = JSON.parse(body);
    let offset = 0, sentBytes = 0;
    while (offset < outstanding.length) {
      // Beacon同样受约64KiB在途总预算约束，按实际UTF-8字节而非事件条数分片。
      const budget = Math.min(48 * 1024, 60 * 1024 - sentBytes);
      if (budget < 2048) break;
      let part = outstanding.slice(offset, offset + (terminal && offset === 0 ? 1 : 100));
      let blob: Blob;
      while (true) {
        blob = new Blob([JSON.stringify({ ...template, batchId: createId(), batchSequence: batchSequence + 1,
          events: part, firstSequence: part[0]?.sequence ?? 0, lastSequence: part.at(-1)?.sequence ?? 0,
        })], { type: "application/json" });
        if (blob.size <= budget || part.length === 1) break;
        part = part.slice(0, Math.ceil(part.length / 2));
      }
      if (blob.size > budget) break; // 不丢事件、不伪称已确认；未发送部分仍保留待重传。
      let sent = false;
      try { sent = navigator.sendBeacon?.("/api/events", blob) === true; } catch { /* try keepalive */ }
      if (!sent) {
        if (!prioritizeClose) break;
        // Shares the browser budget. Never acknowledge or discard on enqueue.
        try {
          void fetch("/api/events", {method:"POST", credentials:"include", body:blob, keepalive:true}).catch(()=>{});
        } catch { break; }
      }
      batchSequence += 1;
      offset += part.length;
      sentBytes += blob.size;
    }
    persistPending();
    return;
  }
  try {
    const response = await fetch("/api/events", {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (await pauseIfRejected(response)) return;
    if (!response.ok) throw new Error("event submission failed");
    const ack = await response.json() as { committed?: boolean; ignored?: boolean; accepted?: number; duplicateCount?: number; rejectedCount?: number };
    const counts = [ack.accepted, ack.duplicateCount, ack.rejectedCount];
    if (!(ack.committed === true || ack.ignored === true)
      || !counts.every(count => typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
      || counts.reduce<number>((sum, count) => sum + (count ?? 0), 0) !== events.length) throw new Error("event commit acknowledgement missing");
    retryCount = 0;
  } catch {
    retryCount += 1;
    if (!capturePaused) queue = [...events, ...queue].slice(-MAX_QUEUE);
  } finally {
    inFlight = null;
    resolveFlight?.(); resolveFlight = undefined;
    persistPending();
  }
}

function pauseTelemetry() {
  capturePaused = true;
  queue = [];
  if (timer) window.clearInterval(timer);
  if (pointerTimer) window.clearInterval(pointerTimer);
}

async function pauseIfRejected(response: Response) {
  if (response.status !== 409) return false;
  const rejection = await response.json().catch(() => null);
  if (rejection?.code !== "collection_paused" && rejection?.code !== "collection_session_changed") return false;
  pauseTelemetry();
  return true;
}

function persistPending() {
  try {
    const pending = capturePaused ? [] : [...(inFlight ?? []), ...queue];
    if (pending.length) localStorage.setItem("store.pending", JSON.stringify({ events: pending.slice(-500), retryCount }));
    else localStorage.removeItem("store.pending");
  } catch { /* 存储不可用不能影响商城业务。 */ }

}

function pointerPayload(event: PointerEvent) {
  return {
    clientX: event.clientX, clientY: event.clientY, pageX: event.pageX, pageY: event.pageY,
    screenX: event.screenX, screenY: event.screenY, movementX: event.movementX, movementY: event.movementY,
    xRatio: event.clientX / Math.max(window.innerWidth, 1), yRatio: event.clientY / Math.max(window.innerHeight, 1),
    pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
    button: event.button, buttons: event.buttons, pressure: event.pressure,
    width: event.width, height: event.height, tiltX: event.tiltX, tiltY: event.tiltY,
    isTrusted: event.isTrusted, scrollX: window.scrollX, scrollY: window.scrollY,
    viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, target: safeTarget(event.target),
  };
}

function modifierPayload(event: KeyboardEvent) {
  return { altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey };
}

function keyCategory(event: KeyboardEvent) {
  if (/^Key[A-Z]$/.test(event.code)) return "letter";
  if (/^(Digit|Numpad)[0-9]$/.test(event.code)) return "digit";
  if (["Backspace", "Delete"].includes(event.key)) return "delete";
  if (["Enter", "NumpadEnter"].includes(event.code)) return "confirm";
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return "navigation";
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return "modifier";
  if (event.key === " ") return "space";
  if (/^F\d{1,2}$/.test(event.key)) return "function";
  return "other";
}

function inputPayload(event: InputEvent | Event) {
  const target = event.target;
  const length = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value.length : null;
  const input = event as InputEvent;
  return { inputType: input.inputType || null, dataLength: typeof input.data === "string" ? input.data.length : null, valueLength: length, isComposing: input.isComposing ?? false, isTrusted: event.isTrusted, target: safeTarget(target) };
}

export function trackBusiness(actionName: string, payload: Record<string, unknown> = {}) {
  add("business_action", { actionName, ...payload });
}

export function trackNetwork(payload: Record<string, unknown>) {
  const validId = (value: unknown) => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
  if (payload.documentId !== documentId || !validId(payload.clientRequestId) || !validId(payload.pageViewId)
    || !["start", "response", "error"].includes(String(payload.phase))
    || typeof payload.pageRoute !== "string" || !payload.pageRoute.startsWith("/")
    || typeof payload.requestPath !== "string" || !/^\/(?!\/)[^?#\s]*$/.test(payload.requestPath)
    || !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(String(payload.method))) return;
  // 网页生命周期通知只允许白名单字段，不能携带控制指令、凭据或来源真值。
  const clean: Record<string, unknown> = { linkageVersion: 1, observation: "client_lifecycle",
    documentId, pageViewId: payload.pageViewId, clientRequestId: payload.clientRequestId,
    phase: payload.phase, method: payload.method, requestPath: payload.requestPath.slice(0, 1000),
    pageRoute: payload.pageRoute.split(/[?#]/)[0].slice(0, 1000) };
  for (const key of ["previousPageViewId", "previousClientRequestId", "documentRequestId"]) {
    const value = payload[key];
    if (typeof value === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(value)) clean[key] = value;
  }
  for (const key of ["pageSequence", "clientRequestSequence", "clientPerformanceNow", "elapsedMs", "statusCode"]) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) clean[key] = value;
  }
  for (const key of ["clientStartedAt", "clientObservedAt"]) {
    const value = payload[key];
    if (typeof value === "string" && value.length <= 80 && Number.isFinite(Date.parse(value))) clean[key] = value;
  }
  if (typeof payload.errorType === "string" && /^[A-Za-z]{1,40}$/.test(payload.errorType)) clean.errorType = payload.errorType;
  add("network_request", clean, { pageViewId: String(clean.pageViewId), route: String(clean.pageRoute) });
}

export function trackPageView(route: string) {
  const context = ensurePageContext();
  if (currentRoute === route && pageViewId === context.pageViewId) return;
  if (currentRoute) add("route_leave", { route: currentRoute, nextRoute: route, nextPageViewId: context.pageViewId,
    scrollX: window.scrollX, scrollY: window.scrollY }, { pageViewId, route: currentRoute });
  pageViewId = context.pageViewId;
  currentRoute = route;
  add("page_view", {
    pageViewId,
    linkageVersion: 1, pageSequence: context.pageSequence, previousPageViewId: context.previousPageViewId,
    documentRequestId: context.documentRequestId,
    route,
    title: document.title,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
    devicePixelRatio: window.devicePixelRatio,
  });
}

async function submitBrowserSnapshot() {
  try {
    const snapshot = await collectBrowserSnapshot(pageViewId, captureDataVersion);
    const response = await fetch("/api/client-info", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(snapshot) });
    if (await pauseIfRejected(response)) persistPending();
  } catch { add("client_component_error", { component: "browser_snapshot" }); }
}

/** 三类主体、全部任务共用同一个 10Hz 位置时钟。 */
export function initTelemetry(prioritizeClose = false) {
  if (initialized) return;
  ensurePageContext();
  initialized = true;
  humanDelivery = prioritizeClose;
  window.__tracecartFinalize = finalizeTelemetry;
  window.addEventListener(BROWSER_CONTEXT_EVENT, () => {
    if (!documentEnded && !capturePaused) trackPageView(window.location.pathname + window.location.search);
  });
  window.addEventListener(BROWSER_NETWORK_EVENT, (event) => {
    try {
      const detail: unknown = (event as CustomEvent).detail;
      if (typeof detail !== "string" || detail.length > 12000) return;
      const payload: unknown = JSON.parse(detail);
      if (payload && typeof payload === "object" && !Array.isArray(payload)) trackNetwork(payload as Record<string, unknown>);
    } catch { /* 客户端观测信号不可影响业务或采集队列。 */ }
  });

  try {
    const parsed = JSON.parse(localStorage.getItem("store.pending") ?? "null") as { events?: TelemetryEvent[]; retryCount?: number } | TelemetryEvent[] | null;
    const pending = Array.isArray(parsed) ? parsed : parsed?.events ?? [];
    queue.push(...pending.slice(-500));
    retryCount = Array.isArray(parsed) ? 0 : parsed?.retryCount ?? 0;
    localStorage.removeItem("store.pending");
  } catch {
    // Ignore malformed prior telemetry.
  }
  void submitBrowserSnapshot();

  document.addEventListener(
    "pointermove",
    (event) => {
      observedPointerMoves += 1;
      // 输入事件只更新最新真实位置；独立时钟负责采样，静止位置也保留。
      latestPointer = event;
    },
    { passive: true, capture: true },
  );
  // 未获得真实位置或页面不可见时不伪造坐标、不追补漏掉的时钟。
  pointerTimer = window.setInterval(() => {
    const tickAt = performance.now();
    timerTicks += 1;
    if (previousTickAt !== null) {
      const gap = tickAt - previousTickAt;
      maxTickGapMs = Math.max(maxTickGapMs, gap);
      if (gap > POINTER_SAMPLE_INTERVAL_MS * 1.5) delayedTicks += 1;
    }
    previousTickAt = tickAt;
    if (document.visibilityState !== "visible") { skippedHidden += 1; return; }
    if (!latestPointer) { skippedUnknownPosition += 1; return; }
    const payload = pointerPayload(latestPointer);
    const { clientX: x, clientY: y } = latestPointer;
    sampledPointerMoves += 1;
    add("pointer_move", { ...payload,
      pageX: x + window.scrollX, pageY: y + window.scrollY,
      movementX: previousSample ? x - previousSample.x : 0,
      movementY: previousSample ? y - previousSample.y : 0,
      target: safeTarget(document.elementFromPoint(x, y)),
      samplingMode: "fixed_interval", sampleIntervalMs: POINTER_SAMPLE_INTERVAL_MS,
    });
    previousSample = { x, y };
  }, POINTER_SAMPLE_INTERVAL_MS);
  for (const type of ["pointerdown", "pointerup", "pointercancel", "pointerenter", "pointerleave"] as const) {
    document.addEventListener(type, (event) => {
      if (type === "pointerleave" && !event.relatedTarget) { latestPointer = null; previousSample = null; }
      else if (type !== "pointerleave") latestPointer = event;
      add(type.replace("pointer", "pointer_"), pointerPayload(event));
    }, { passive: true, capture: true });
  }

  for (const type of ["click", "dblclick", "contextmenu"] as const) {
    document.addEventListener(type, (event) => add(type, pointerPayload(event as PointerEvent)), { capture: true });
  }
  for (const type of ["dragstart", "drag", "dragend", "drop"] as const) {
    document.addEventListener(type, (event) => add(type, { clientX: event.clientX, clientY: event.clientY, isTrusted: event.isTrusted, target: safeTarget(event.target) }), { capture: true });
  }

  document.addEventListener("keydown", (event) => add("key_down", { code: event.code, keyCategory: keyCategory(event), repeat: event.repeat, location: event.location, isComposing: event.isComposing, isTrusted: event.isTrusted, ...modifierPayload(event), target: safeTarget(event.target) }), { capture: true });
  document.addEventListener("keyup", (event) => add("key_up", { code: event.code, keyCategory: keyCategory(event), repeat: event.repeat, location: event.location, isComposing: event.isComposing, isTrusted: event.isTrusted, ...modifierPayload(event), target: safeTarget(event.target) }), { capture: true });
  for (const type of ["beforeinput", "input"] as const) document.addEventListener(type, (event) => add(type, inputPayload(event)), { capture: true });
  document.addEventListener("change", (event) => add("change", inputPayload(event)), { capture: true });
  for (const type of ["compositionstart", "compositionupdate", "compositionend"] as const) document.addEventListener(type, (event) => add(type.replace("composition", "composition_"), { dataLength: event.data.length, isTrusted: event.isTrusted, target: safeTarget(event.target) }), { capture: true });
  document.addEventListener("paste", (event) => add("paste", { types: Array.from(event.clipboardData?.types ?? []), textLength: event.clipboardData?.getData("text/plain").length ?? null, isTrusted: event.isTrusted, target: safeTarget(event.target) }), { capture: true });
  for (const type of ["copy", "cut"] as const) document.addEventListener(type, (event) => add(type, { isTrusted: event.isTrusted, target: safeTarget(event.target) }), { capture: true });
  document.addEventListener("focusin", (event) => add("focus_in", { target: safeTarget(event.target) }), { capture: true });
  document.addEventListener("focusout", (event) => add("focus_out", { target: safeTarget(event.target) }), { capture: true });

  window.addEventListener("wheel", (event) => add("wheel", { deltaX: event.deltaX, deltaY: event.deltaY, deltaZ: event.deltaZ, deltaMode: event.deltaMode, clientX: event.clientX, clientY: event.clientY, isTrusted: event.isTrusted, target: safeTarget(event.target) }), { passive: true, capture: true });

  window.addEventListener(
    "scroll",
    () => {
      const now = performance.now();
      if (now - lastScrollAt < 50) { droppedScrollEvents += 1; return; }
      lastScrollAt = now;
      add("scroll", {
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        documentHeight: document.documentElement.scrollHeight,
        viewportHeight: window.innerHeight,
      });
    },
    { passive: true },
  );
  if ("onscrollend" in window) window.addEventListener("scrollend", () => add("scroll_end", { scrollX: window.scrollX, scrollY: window.scrollY }), { passive: true });

  document.addEventListener("visibilitychange", () => {
    add("visibility_change", { state: document.visibilityState });
    if (document.visibilityState === "hidden") { latestPointer = null; previousSample = null; void flush(!prioritizeClose); }
  });
  window.addEventListener("focus", () => add("window_focus"));
  window.addEventListener("blur", () => add("window_blur"));
  window.addEventListener("online", () => add("network_online"));
  window.addEventListener("offline", () => add("network_offline"));
  window.addEventListener("resize", () => add("viewport_resize", { viewportWidth: innerWidth, viewportHeight: innerHeight, outerWidth, outerHeight, devicePixelRatio }), { passive: true });
  window.addEventListener("pageshow", (event) => add("page_show", { persisted: event.persisted }));
  window.addEventListener("pagehide", (event) => {
    add("page_hide", { persisted: event.persisted, scrollY: window.scrollY });
    endDocument(prioritizeClose);
    void flush(true, prioritizeClose);
  });

  window.addEventListener("beforeunload", () => {
    add("page_leave", { scrollY: window.scrollY });
    if (!prioritizeClose) void flush(true);
    else void flush();
  });
  window.addEventListener("error", (event) => add("client_error", { errorType: event.error?.name ?? "Error", sameOriginScript: event.filename?.startsWith(location.origin) ?? false }));
  window.addEventListener("unhandledrejection", (event) => add("unhandled_rejection", { reasonType: event.reason?.constructor?.name ?? typeof event.reason }));
  window.addEventListener("load", () => {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation) add("navigation_timing", { type: navigation.type, domInteractive: navigation.domInteractive, domContentLoadedEventEnd: navigation.domContentLoadedEventEnd, loadEventEnd: navigation.loadEventEnd, transferSize: navigation.transferSize, encodedBodySize: navigation.encodedBodySize });
  }, { once: true });
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) add("long_task", { duration: entry.duration, startTime: entry.startTime });
    });
    observer.observe({ type: "longtask", buffered: true });
  } catch { /* Unsupported without affecting collection. */ }

  timer = window.setInterval(() => {
    // 页面活动时钟独立于指针；键盘/语义操作也留下真实可见、焦点与单调时间证据。
    add("page_activity");
    void flush();
  }, 1000);
  add("client_ready", { pageViewId, dataVersion: captureDataVersion });
}

export function stopTelemetry() {
  if (timer) window.clearInterval(timer);
  if (pointerTimer) window.clearInterval(pointerTimer);
  latestPointer = null; previousSample = null;
  void flush(true);
}
