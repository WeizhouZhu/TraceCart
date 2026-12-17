import { randomUUID } from "node:crypto";
import type { BrowserPageContext } from "../../contracts/browser-page";

export interface RequestPageLinkage extends Partial<BrowserPageContext> {
  linkageVersion?: number;
  clientRequestSequence?: number;
  previousClientRequestId?: string;
  clientStartedAt?: string;
  clientPerformanceNow?: number;
  linkageEvidence: "client_headers" | "server_document" | "unavailable";
}

const id = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(value) ? value : undefined;
const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
const positive = (value: unknown) => typeof value === "string" && /^[1-9][0-9]{0,14}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;

/** 客户端关联字段永远不是来源/任务真值；无完整上下文时明确标为不可用。 */
export function readRequestPageLinkage(headers: Record<string, unknown>, clientRequestId?: string): RequestPageLinkage {
  const documentId = uuid(headers["x-browser-document-id"]);
  const pageViewId = uuid(headers["x-browser-page-id"]);
  const pageSequence = positive(headers["x-browser-page-sequence"]);
  let pageRoute: string | undefined;
  try {
    const encoded = headers["x-browser-page-route"];
    const route = typeof encoded === "string" && encoded.length <= 3000 ? decodeURIComponent(encoded) : "";
    if (/^\/(?!\/)[^?#\u0000-\u0020\u007f]*$/.test(route) && route.length <= 1000) pageRoute = route;
  } catch { /* 畸形 URI 不影响业务请求。 */ }
  if (!clientRequestId || !documentId || !pageViewId || !pageSequence || !pageRoute) return { linkageEvidence: "unavailable" };
  const started = headers["x-browser-started-at"];
  const clock = headers["x-browser-performance-now"];
  return { linkageVersion: 1, linkageEvidence: "client_headers", documentId, pageViewId, pageSequence, pageRoute,
    previousPageViewId: uuid(headers["x-browser-previous-page-id"]),
    documentRequestId: id(headers["x-browser-document-request-id"]),
    clientRequestSequence: positive(headers["x-browser-request-sequence"]),
    previousClientRequestId: id(headers["x-browser-previous-request-id"]),
    clientStartedAt: typeof started === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(started) && Number.isFinite(Date.parse(started)) ? started : undefined,
    clientPerformanceNow: typeof clock === "string" && clock.length <= 32 && clock.trim() !== "" && Number.isFinite(Number(clock)) && Number(clock) >= 0 ? Number(clock) : undefined };
}

/** 所有商城 HTML 使用同一中性种子，将导航请求与新文档关联；不按来源分支。 */
export function seedDocumentPage(html: string, requestId: string, pathname: string) {
  if (!html.includes("</head>")) return undefined;
  const context: BrowserPageContext = { documentId: randomUUID(), pageViewId: randomUUID(),
    pageSequence: 1, pageRoute: pathname, documentRequestId: requestId };
  const markup = `<meta name="browser-page-context" content="${encodeURIComponent(JSON.stringify(context))}">`;
  return { html: html.replace("</head>", markup + "</head>"), context };
}

// Deferred classic scripts and the storefront module execute in document order.
export function injectHumanCapture(html:string) {
  const tag = '<script src="/api/human-capture/module.js" defer></script>';
  return html.replace(/<head(?:\s[^>]*)?>/i, head=>head+tag);
}
