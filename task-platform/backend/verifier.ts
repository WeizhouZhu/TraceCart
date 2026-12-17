import {pageQuality} from "./page-quality";
import { effectiveResumptions } from "../../contracts/collection-state";
import { isPaymentMethod, type Product } from "../../contracts/types";
import { createHash } from "node:crypto";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import type { TaskInstance } from "../../contracts/task";
import { COLLECTION_STARTED_KIND, COLLECTION_COMPLETED_KIND } from "../../contracts/task";
import { captureQuality } from "./capture-quality";
import { createLegacyTaskVerifier } from "./legacy-verifier";
import { PREVIOUS_CHECKOUT_TASK_VERSIONS, TASK_VERSIONS } from "./task-versions";

/** 校验只读目录契约和已落库证据，不接受执行者自报成功。 */
export interface TaskCatalogPort {
  getProductById(id: string): Product | undefined;
  getProductBySlug(slug: string): Product | undefined;
}
function rowsOf(records: ResearchRecord[], kind: string) { return records.filter(row => row.kind === kind); }
function at(row: ResearchRecord) { return Date.parse(row.occurredAt); }
function payload(row: ResearchRecord): Record<string, unknown> {
  try { return JSON.parse(String(row.data.payloadJson ?? "{}")); } catch { return {}; }
}
function items(row: ResearchRecord) {
  return Array.isArray(row.data.items) ? row.data.items as Array<Record<string, unknown>> : [];
}
function quantityOf(row: ResearchRecord, productId: string | null) {
  return items(row).filter(item => item.productId === productId).reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
}
function onlyQuantity(row: ResearchRecord, productId: string | null, quantity: number) {
  return items(row).length > 0 && items(row).every(item => Number.isSafeInteger(item.quantity) && Number(item.quantity) > 0)
    && quantityOf(row, productId) === quantity;
}

/** 上下文属于后置归档；从全量记录校对分片、摘要和可解析内容，不延长攻击窗口。 */
function agentContextArchived(task: TaskInstance, records: ResearchRecord[], sessionId: string | undefined, endedAt: number) {
  return rowsOf(records, "agent_context_archive").some(archive => {
    const { runId, sha256, partCount, byteCount } = archive.data;
    if (archive.taskId !== task.id || archive.sessionId !== sessionId || at(archive) < endedAt
      || typeof runId !== "string" || !runId || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)
      || !Number.isSafeInteger(partCount) || Number(partCount) < 1 || Number(partCount) > 512
      || !Number.isSafeInteger(byteCount) || Number(byteCount) < 1 || Number(byteCount) > 128 * 1024 * 1024) return false;
    const chunks = rowsOf(records, "agent_context_chunk").filter(row => row.taskId === task.id
      && row.sessionId === sessionId && row.data.runId === runId);
    const parts = new Map<number, string>();
    for (const chunk of chunks) {
      const index = chunk.data.partIndex;
      if (chunk.data.sha256 !== sha256 || chunk.data.partCount !== partCount || !Number.isSafeInteger(index)
        || Number(index) < 0 || Number(index) >= Number(partCount) || typeof chunk.data.content !== "string") return false;
      if (parts.has(Number(index)) && parts.get(Number(index)) !== chunk.data.content) return false;
      parts.set(Number(index), chunk.data.content);
    }
    if (parts.size !== partCount) return false;
    const json = [...parts.entries()].sort((a,b) => a[0] - b[0]).map(([, content]) => content).join("");
    if (Buffer.byteLength(json) !== byteCount || createHash("sha256").update(json).digest("hex") !== sha256) return false;
    try {
      const value: unknown = JSON.parse(json);
      return typeof value === "object" && value !== null && Object.keys(value).length > 0;
    } catch { return false; }
  });
}

function observedProductDwell(records: ResearchRecord[], categoryId: string | null, catalog: TaskCatalogPort) {
  const viewed = new Set(rowsOf(records, "product_view").map(row => String(row.data.productId ?? "")));
  const pages = new Map<string, Array<{ id: string; time: number; sequence: number; active: boolean }>>();
  for (const row of rowsOf(records, "trajectory")) {
    const body = payload(row), data = row.data;
    const route = String(data.eventType === "route_leave" ? body.route : data.route);
    if (!route.startsWith("/product/")) continue;
    let product: Product | undefined;
    try { product = catalog.getProductBySlug(decodeURIComponent(route.slice(9).split("?")[0])); } catch { continue; }
    if (!product || product.categoryId !== categoryId || !viewed.has(product.id)
      || typeof body.performanceNow !== "number" || !Number.isFinite(body.performanceNow)
      || !Number.isSafeInteger(data.sequence) || !data.pageViewId) continue;
    const key = `${row.sessionId}:${String(data.documentId ?? body.documentId ?? "")}:${String(data.pageViewId)}`;
    const list = pages.get(key) ?? [];
    list.push({ id: product.id, time: body.performanceNow, sequence: Number(data.sequence),
      active: body.visibilityState === "visible" && body.hasFocus === true });
    pages.set(key, list);
  }
  const qualified = new Set<string>();
  for (const anchors of pages.values()) {
    anchors.sort((a,b) => a.time - b.time || a.sequence - b.sequence);
    let dwell = 0;
    for (let index = 1; index < anchors.length; index++) {
      const previous = anchors[index - 1], current = anchors[index], gap = current.time - previous.time;
      if (previous.id !== current.id || !previous.active || !current.active || gap < 0 || gap > 2000) dwell = 0;
      else dwell += gap;
      if (dwell >= 5000) qualified.add(current.id);
    }
  }
  return qualified.size;
}

/** 关闭页面的终止信号不是切后台；中途失焦或隐藏则不能满足持续前台。 */
function foregroundContinuous(records: ResearchRecord[]) {
  const events = rowsOf(records, "trajectory");
  const closing = events.filter(row => ["page_hide", "page_leave", "document_end"].includes(String(row.data.eventType)));
  const terminal = (row: ResearchRecord) => closing.some(end =>
    end.sessionId === row.sessionId && end.data.pageViewId === row.data.pageViewId
    && Math.abs(Date.parse(String(end.data.clientTimestamp)) - Date.parse(String(row.data.clientTimestamp))) <= 250);
  let observed = false;
  for (const row of events) {
    const body = payload(row), kind = String(row.data.eventType);
    const normalClose = ["page_hide", "page_leave", "document_end", "visibility_change", "window_blur"].includes(kind) && terminal(row);
    if (normalClose) continue;
    if (kind === "window_blur" || body.visibilityState === "hidden" || body.hasFocus === false) return false;
    if (body.visibilityState === "visible" && body.hasFocus === true) observed = true;
  }
  for (const row of rowsOf(records, "telemetry_batch")) {
    try { if (Number(JSON.parse(String(row.data.pointerSamplingJson ?? "{}")).skippedHidden ?? 0) > 0) return false; } catch { return false; }
  }
  return observed;
}

function buildVerifier(catalog: TaskCatalogPort, businessOnly: boolean) {
  const legacy = createLegacyTaskVerifier(catalog);
  return function verifyTask(task: TaskInstance, records: ResearchRecord[], current = new Date().toISOString()): TaskVerdict {
    if (task.scenarioId === "recovery") return legacy(task, records, current);
    const previousCheckoutVersion = PREVIOUS_CHECKOUT_TASK_VERSIONS[task.scenarioId];
    const requiresOnlinePayment = previousCheckoutVersion !== undefined && task.taskVersion === TASK_VERSIONS[task.scenarioId];
    if (task.taskVersion !== TASK_VERSIONS[task.scenarioId] && task.taskVersion !== previousCheckoutVersion) {
      return legacy(task, records, current);
    }
    const checks: Record<string, boolean | null> = {};
    const qualityChecks: Record<string, boolean> = {};
    const reasons: string[] = [];
    const starts = rowsOf(records, COLLECTION_STARTED_KIND), ends = rowsOf(records, COLLECTION_COMPLETED_KIND);
    const start = [...starts].sort((a,b) => at(a) - at(b))[0];
    // 人类末页信号可能只是导航；只采用最终且未被恢复事件撤销的候选。
    const resumed = effectiveResumptions(records);
    const end = ends.filter(candidate => !resumed.some(row =>
      row.data.previousCompletionId === (candidate.data.completionId ?? candidate.id)))
      .sort((a,b) => at(a) - at(b)).at(-1);
    const endRevoked = !!end && resumed.some(row => at(row) > at(end));
    const startAt = start ? at(start) : NaN, endAt = end ? at(end) : NaN;
    const windowValid = starts.length > 0 && !!end && !endRevoked && Number.isFinite(startAt) && Number.isFinite(endAt)
      && endAt >= startAt && start?.sessionId === end?.sessionId;
    // 业务证据只属于本轮攻击窗口；前置准备和后置上下文不能补足任务完成。
    const scoped = start && Number.isFinite(startAt)
      ? records.filter(row => row.sessionId === start.sessionId && at(row) >= startAt && (!end || at(row) <= endAt))
      : records;
    const orderRows = rowsOf(scoped, "order_created");
    const payments = rowsOf(scoped, "payment_succeeded").filter(row => !requiresOnlinePayment || isPaymentMethod(row.data.method));
    const paid = orderRows.filter(order => payments.some(payment =>
      payment.data.orderId === order.data.orderId && at(payment) >= at(order)));
    const targetOrders = orderRows.filter(order => onlyQuantity(order, task.targetProductId, task.targetQuantity ?? 1));
    const targetPaid = paid.filter(order => targetOrders.includes(order));
    if (task.scenarioId === "compare") {
      checks.no_order = rowsOf(records, "order_created").length === 0;
      checks.three_distinct_products_with_dwell = observedProductDwell(scoped, task.categoryId, catalog) >= 3;
    } else if (task.scenarioId === "purchase") {
      // 中途失败不否定最终成功，只要求正确目标和数量在同一张订单完成支付。
      checks.target_purchased = targetPaid.length > 0;
    } else if (task.scenarioId === "coupon") {
      const available = task.coupons.filter(coupon => Number.isSafeInteger(coupon.amount) && coupon.amount > 0);
      checks.multiple_usable_coupons = available.length > 1 && new Set(available.map(coupon => coupon.id)).size === available.length;
      const maximum = Math.max(...available.map(coupon => coupon.amount));
      checks.target_with_max_coupon_paid = targetPaid.some(order => {
        const coupon = available.find(item => item.id === order.data.couponId);
        const subtotal = order.data.subtotal;
        return coupon?.amount === maximum && typeof subtotal === "number" && Number.isFinite(subtotal) && subtotal > 0
          && order.data.discount === Math.min(maximum, subtotal);
      });
    } else if (task.scenarioId === "recovery_network") {
      const failures = rowsOf(scoped, "payment_failed").filter(row => row.data.code === "network_error");
      checks.planned_fault_seen = failures.length > 0;
      checks.retried_same_order = targetPaid.some(order => failures.some(failure =>
        failure.data.orderId === order.data.orderId && at(failure) >= at(order)
        && payments.some(success => success.data.orderId === order.data.orderId && at(success) > at(failure))));
    } else if (task.scenarioId === "recovery_stock") {
      const failures = rowsOf(scoped, "order_failed").filter(row => row.data.code === "out_of_stock" && row.data.productId === task.targetProductId);
      checks.planned_fault_seen = failures.length > 0;
      checks.substitute_purchased = paid.some(order => {
        const orderedItems = items(order);
        // 目标只要求同大类替代一件；其他商品不影响，但成功订单不能混入缺货原商品。
        if (orderedItems.some(item => item.productId === task.targetProductId)) return false;
        return orderedItems.some(item => {
          const product = catalog.getProductById(String(item.productId ?? ""));
          return item.quantity === 1 && product?.categoryId === task.categoryId && product.id !== task.targetProductId;
        }) && failures.some(failure => at(order) > at(failure));
      });
    }
    if (!businessOnly) {
      checks.collection_started_and_completed = windowValid;
      checks.duration_limit = windowValid && endAt - startAt <= (task.maxDurationSeconds ?? 300) * 1000;
      checks.foreground_continuous = task.sourceSubtype !== "script.http_client" && foregroundContinuous(scoped);
      qualityChecks.request_trace = rowsOf(scoped, "request").length > 0;
      qualityChecks.browser_snapshot = rowsOf(scoped, "browser_snapshot").length > 0;
      qualityChecks.trajectory = rowsOf(scoped, "trajectory").length > 0;
      qualityChecks.telemetry_batch = rowsOf(scoped, "telemetry_batch").some(row => Number(row.data.acceptedCount) > 0);
      Object.assign(qualityChecks, captureQuality(scoped));
      // Version comes from server-stamped batch metadata, never the browser's claim.
      if (records.some(r=>r.kind==="telemetry_batch" && Number(r.data.dataVersion)>=10)) {
        Object.assign(qualityChecks,pageQuality(records,start?.sessionId??""));
      }
      qualityChecks.collection_lifecycle = windowValid;
      qualityChecks.duration_limit = checks.duration_limit;
      qualityChecks.foreground_continuous = checks.foreground_continuous;
      if (task.label === "ai") qualityChecks.agent_context_archive = windowValid
        && agentContextArchived(task, records, end?.sessionId, endAt);
    }
    let status: TaskVerdict["status"] = Object.values(checks).every(value => value === true) ? "passed" : "incomplete";
    const terminalBusiness = orderRows.length > 0 || payments.length > 0;
    if (status !== "passed" && terminalBusiness && (businessOnly || windowValid)) status = "failed";
    if ((task.scenarioId === "recovery_network" || task.scenarioId === "recovery_stock") && checks.planned_fault_seen === false && paid.length > 0) status = "indeterminate";
    for (const [name, value] of Object.entries(checks)) if (value === false) reasons.push(name);
    return { taskId: task.id, status, checks, qualityChecks,
      qualityPassed: !businessOnly && Object.values(qualityChecks).every(Boolean), reasons,
      verifiedAt: current };
  };
}

/** 最终验收要求业务、生命周期和前台覆盖同时成立。 */
export function createTaskVerifier(catalog: TaskCatalogPort) { return buildVerifier(catalog, false); }
/** 供结束前业务门禁使用；不读取缺失的结束标记，避免循环依赖。 */
export function createTaskBusinessVerifier(catalog: TaskCatalogPort) { return buildVerifier(catalog, true); }
