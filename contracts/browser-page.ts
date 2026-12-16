/** 中性的浏览器请求上下文；所有访问者一致，不包含任务、来源或采集凭据。 */
export interface BrowserPageContext {
  documentId: string;
  pageViewId: string;
  previousPageViewId?: string;
  pageSequence: number;
  pageRoute: string;
  documentRequestId?: string;
}

export const BROWSER_CONTEXT_EVENT = "browser-page-context";
export const BROWSER_NETWORK_EVENT = "browser-request-lifecycle";
const PAGE_CONTEXT_ATTRIBUTE = "data-browser-page-context";
const PAGE_LOCATION_ATTRIBUTE = "data-browser-location-key";
let fallbackPageContext: BrowserPageContext | undefined;
let contextRouteKey = "";
let clientRequestSequence = 0;
const priorPageRequests = new Map<string, string>();
let pageTrackingInstalled = false;

/** 同步观察 SPA 导航，不依赖采集器的轮询，访问者之间没有分支。 */
export function installBrowserPageTracking() {
  if (pageTrackingInstalled) return;
  pageTrackingInstalled = true;
  browserPageContext();
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method];
    window.history[method] = function (...args: Parameters<History[typeof method]>) {
      original.apply(this, args);
      browserPageContext();
    };
  }
  window.addEventListener("popstate", () => { browserPageContext(); });
}

/** 共享 DOM 上只放页面身份，隔离世界与网页使用同一身份；无控制消息或身份真值。 */
export function browserPageContext(): BrowserPageContext {
  const root = document.documentElement;
  const routeKey = window.location.pathname + window.location.search;
  let context: BrowserPageContext | undefined;
  try {
    const raw = root?.getAttribute?.(PAGE_CONTEXT_ATTRIBUTE);
    if (raw) context = JSON.parse(raw);
    if (!context) {
      const seed = document.querySelector?.('meta[name="browser-page-context"]')?.getAttribute("content");
      if (seed) context = JSON.parse(decodeURIComponent(seed));
    }
  } catch { /* 没有服务端种子时生成真正的新文档上下文，不回填历史。 */ }
  context ??= fallbackPageContext;
  if (!context?.documentId || !context.pageViewId || !Number.isSafeInteger(context.pageSequence)) {
    context = { documentId: crypto.randomUUID(), pageViewId: crypto.randomUUID(), pageSequence: 1,
      pageRoute: window.location.pathname };
  }
  const sharedRouteKey = root?.getAttribute?.(PAGE_LOCATION_ATTRIBUTE) ?? contextRouteKey;
  if (sharedRouteKey && sharedRouteKey !== routeKey) {
    context = { ...context, previousPageViewId: context.pageViewId,
      pageViewId: crypto.randomUUID(), pageSequence: context.pageSequence + 1,
      pageRoute: window.location.pathname };
  }
  contextRouteKey = routeKey;
  const changed = fallbackPageContext?.pageViewId !== context.pageViewId;
  fallbackPageContext = context;
  root?.setAttribute?.(PAGE_CONTEXT_ATTRIBUTE, JSON.stringify(context));
  root?.setAttribute?.(PAGE_LOCATION_ATTRIBUTE, routeKey);
  if (changed && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(BROWSER_CONTEXT_EVENT, { detail: JSON.stringify(context) }));
  }
  return { ...context };
}

export interface BrowserRequestContext extends BrowserPageContext {
  clientRequestId: string;
  clientRequestSequence: number;
  previousClientRequestId?: string;
  clientStartedAt: string;
  clientPerformanceNow: number;
}

export function startBrowserRequest(): BrowserRequestContext {
  const page = browserPageContext();
  const clientRequestId = crypto.randomUUID();
  const previousClientRequestId = priorPageRequests.get(page.pageViewId);
  priorPageRequests.set(page.pageViewId, clientRequestId);
  // 只保留当前页和少量在途旧页的顺序，不形成无限浏览历史。
  if (priorPageRequests.size > 64) priorPageRequests.delete(priorPageRequests.keys().next().value!);
  return { ...page, clientRequestId, previousClientRequestId,
    clientRequestSequence: ++clientRequestSequence,
    clientStartedAt: new Date().toISOString(), clientPerformanceNow: performance.now() };
}

export function browserRequestHeaders(context: BrowserRequestContext, original?: HeadersInit) {
  const headers = new Headers(original);
  headers.set("x-request-id", context.clientRequestId);
  headers.set("x-browser-document-id", context.documentId);
  headers.set("x-browser-page-id", context.pageViewId);
  headers.set("x-browser-page-sequence", String(context.pageSequence));
  headers.set("x-browser-page-route", encodeURIComponent(context.pageRoute));
  headers.set("x-browser-request-sequence", String(context.clientRequestSequence));
  headers.set("x-browser-started-at", context.clientStartedAt);
  headers.set("x-browser-performance-now", String(context.clientPerformanceNow));
  for (const [key, value] of [["x-browser-previous-page-id", context.previousPageViewId],
    ["x-browser-previous-request-id", context.previousClientRequestId],
    ["x-browser-document-request-id", context.documentRequestId]]) {
    if (value) headers.set(key!, value); else headers.delete(key!);
  }
  return headers;
}

/** 仅提供可被伪造的客户端观测，不提供采集控制、任务身份或跨源通信。 */
export function publishBrowserNetwork(context: BrowserRequestContext,
  detail: { phase: "start" | "response" | "error"; method: string; requestPath: string; statusCode?: number; errorType?: string }) {
  try {
    window.dispatchEvent(new CustomEvent(BROWSER_NETWORK_EVENT, { detail: JSON.stringify({
      ...context, ...detail, linkageVersion: 1, clientObservedAt: new Date().toISOString(),
      elapsedMs: Math.max(0, performance.now() - context.clientPerformanceNow),
    }) }));
  } catch { /* 观测失败不得影响商城业务请求。 */ }
}
