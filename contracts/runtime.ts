// 同一运行进程中的会话及业务状态契约；不包含平台业务函数。
import type { SessionInfo, Order, PaymentSession, CartItem } from "./types";
import type { FastifyRequest } from "fastify";
import type { BrowserPageContext } from "./browser-page";
export interface StoredSession extends SessionInfo {
  dataVersion?: number;
  taskVersion?: string;
  siteBuild?: string;
  catalogHash?: string;
  startedAt: string;
  endedAt: string;
  sourceIp: string;
  userAgent: string;
  requestCount: number;
  trajectoryCount: number;
  collectionLinkId?: string | null;
  participantId?: string | null;
  nickname?: string | null;
  /** 人类明确同意后使用页面采集；机器主体仍使用插件。 */
  humanCapture?: boolean;
  captureMode?: "unlabeled" | "labeled";
  actorMetadata?: Record<string, string | number | boolean>;
}
export interface StoredOrder extends Order { sessionId: string; idempotencyKey: string }
export interface StoredPayment extends PaymentSession { sessionId: string }
export interface StoredCart { sessionId: string; items: CartItem[]; updatedAt: string }
export interface RequestBodyOrder { items?: Order["items"]; quote?: Order["quote"]; checkout: Order["checkout"]; idempotencyKey: string }
export interface TraceRequest extends FastifyRequest {
  traceStart?: bigint; traceSessionId?: string; traceClientRequestId?: string;
  traceAppReceivedAt?: string; traceBodyParsedAt?: string; traceResponseReadyAt?: string;
  tracePageLinkage?: Partial<BrowserPageContext> & {
    linkageVersion?: number; linkageEvidence: "client_headers" | "server_document" | "unavailable";
    clientRequestSequence?: number; previousClientRequestId?: string;
    clientStartedAt?: string; clientPerformanceNow?: number;
  };
}

