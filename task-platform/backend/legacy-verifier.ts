// 冻结解释已签发的旧任务：新成功契约不得静默改变存量任务判定。
import { captureQuality } from "./capture-quality";
import type { Product } from "../../contracts/types";
import type { ResearchRecord, TaskVerdict } from "../../contracts/research";
import type { TaskInstance } from "./scenarios";



function recordOf(records: ResearchRecord[], kind: string) {
  return records.filter((row) => row.kind === kind);
}

function paidOrderIds(records: ResearchRecord[]) {
  return new Set(recordOf(records, "payment_succeeded").map((row) => String(row.data.orderId ?? "")));
}

/** 校验器只通过商品查询契约读取目录，不导入商城服务实现。 */
export interface TaskCatalogPort {
  getProductById(id: string): Product | undefined;
  getProductBySlug(slug: string): Product | undefined;
}

export function createLegacyTaskVerifier(catalog: TaskCatalogPort) {
  const { getProductById, getProductBySlug } = catalog;

  function completedProductDwell(records: ResearchRecord[], categoryId: string | null) {
    const viewed = new Set(recordOf(records, "product_view").map((row) => String(row.data.productId ?? "")));
    const events = recordOf(records, "trajectory").sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    const entered = new Map<string, number>();
    const qualified = new Set<string>();
    for (const event of events) {
      let payload: Record<string, unknown> = {};
      try { if (typeof event.data.payloadJson === "string") payload = JSON.parse(event.data.payloadJson); } catch { continue; }
      const kind = String(event.data.eventType ?? "");
      const route = kind === "route_leave" ? String(payload.route ?? "") : String(event.data.route ?? "");
      if (!route.startsWith("/product/")) continue;
      let slug = "";
      try { slug = decodeURIComponent(route.slice("/product/".length).split("?")[0]); } catch { continue; }
      const product = getProductBySlug(slug);
      if (!product || product.categoryId !== categoryId || !viewed.has(product.id)) continue;
      const at = Date.parse(String(event.data.clientTimestamp ?? ""));
      if (!Number.isFinite(at)) continue;
      if (kind === "page_view") entered.set(product.id, at);
      if (kind === "route_leave" || kind === "page_leave") {
        const start = entered.get(product.id);
        if (start !== undefined && at - start >= 5_000 && at - start <= 30 * 60_000) qualified.add(product.id);
        entered.delete(product.id);
      }
    }
    return qualified.size;
  }

  // 新版只累计页面可见且有焦点的客户端单调时间锚，不用校验时刻补足停留。
  function observedProductDwell(records: ResearchRecord[], categoryId: string | null) {
    const viewed = new Set(recordOf(records, "product_view").map((row) => String(row.data.productId ?? "")));
    const pages = new Map<string, Array<{ productId: string; at: number; sequence: number; active: boolean }>>();
    for (const row of recordOf(records, "trajectory")) {
      const data = row.data;
      let payload: Record<string, unknown>;
      try { payload = JSON.parse(String(data.payloadJson ?? "{}")); } catch { continue; }
      const route = String(data.eventType === "route_leave" ? payload.route : data.route);
      if (!route.startsWith("/product/")) continue;
      let product;
      try { product = getProductBySlug(decodeURIComponent(route.slice(9).split("?")[0])); } catch { continue; }
      const at = Number(payload.performanceNow);
      const sequence = Number(data.sequence);
      if (!product || product.categoryId !== categoryId || !viewed.has(product.id)
        || typeof payload.performanceNow !== "number" || !Number.isFinite(at) || !Number.isSafeInteger(sequence)) continue;
      const key = `${row.sessionId}:${String(data.pageViewId ?? "")}`;
      if (!data.pageViewId) continue;
      const list = pages.get(key) ?? [];
      list.push({ productId: product.id, at, sequence, active: payload.visibilityState === "visible" && payload.hasFocus === true });
      pages.set(key, list);
    }
    const qualified = new Set<string>();
    for (const events of pages.values()) {
      events.sort((a, b) => a.at - b.at || a.sequence - b.sequence);
      let accumulated = 0;
      for (let i = 1; i < events.length; i++) {
        const previous = events[i - 1], current = events[i];
        const gap = current.at - previous.at;
        if (current.productId !== previous.productId || !current.active || !previous.active || gap < 0 || gap > 2000) accumulated = 0;
        else accumulated += gap;
        if (accumulated >= 5000) qualified.add(current.productId);
      }
    }
    return qualified.size;
  }

  function verifyTask(task: TaskInstance, records: ResearchRecord[], current = new Date().toISOString()): TaskVerdict {
    const currentRules = false;
    const checks: Record<string, boolean | null> = {};
    const reasons: string[] = [];
    const orderRows = recordOf(records, "order_created");
    const paid = paidOrderIds(records);
    // HTTP 脚本不产生浏览器遥测，质量要求按采集通道确定。
    const browserActor = task.label !== "script" || task.sourceSubtype !== "script.http_client";
    const qualityChecks: Record<string, boolean> = {
      request_trace: recordOf(records, "request").length > 0,
    };
    if (browserActor) {
      qualityChecks.browser_snapshot = recordOf(records, "browser_snapshot").length > 0;
      qualityChecks.trajectory = recordOf(records, "trajectory").length > 0;
      qualityChecks.telemetry_batch = recordOf(records, "telemetry_batch")
        .some((row) => Number(row.data.acceptedCount) > 0);
    }

    if (browserActor && currentRules) Object.assign(qualityChecks, captureQuality(records));

    if (task.scenarioId === "compare") {
      checks.no_order = orderRows.length === 0;
      if (task.taskVersion === "compare-v2") {
        checks.three_distinct_products_with_dwell = (currentRules ? observedProductDwell(records, task.categoryId) : completedProductDwell(records, task.categoryId)) >= 3;
      } else {
      // 已冻结的比较任务按其自身版本解释，不能改写存量数据的完成语义。
      const answers = recordOf(records, "comparison_answer");
      const answer = answers.at(-1)?.data;
      const candidates = Array.isArray(answer?.candidates) ? answer.candidates as Array<Record<string, unknown>> : [];
      const viewed = new Set(recordOf(records, "product_view").map((row) => String(row.data.productId ?? "")));
      const ids = candidates.map((item) => String(item.productId ?? ""));
      checks.enough_candidates = new Set(ids).size >= 2;
      checks.candidates_viewed = ids.length > 0 && ids.every((id) => viewed.has(id));
      checks.facts_match_catalog = candidates.length > 0 && candidates.every((item) => {
        const product = getProductById(String(item.productId ?? ""));
        return product?.categoryId === task.categoryId
          && product.variants.some((variant) => variant.price === item.price)
          && product.rating === item.rating;
      });
      checks.choice_explained = ids.includes(String(answer?.chosenProductId ?? ""))
        && String(answer?.reason ?? "").trim().length >= 5;
      if (!answer) reasons.push("No comparison answer submitted");
      }
    } else {
      const matchingOrders = orderRows.filter((row) => {
        const items = Array.isArray(row.data.items) ? row.data.items as Array<Record<string, unknown>> : [];
        return items.some((item) => item.productId === task.targetProductId && item.quantity === 1);
      });
      const paidOrders = orderRows.filter((row) => paid.has(String(row.data.orderId ?? "")));
      checks.order_paid = paidOrders.length > 0;

      if (task.scenarioId === "purchase") {
        checks.target_purchased = matchingOrders.some((row) => paid.has(String(row.data.orderId ?? "")));
        checks.no_fault = recordOf(records, "order_failed").length === 0 && recordOf(records, "payment_failed").length === 0;
      }

      if (task.scenarioId === "coupon") {
        const maxAmount = Math.max(...task.coupons.map((coupon) => coupon.amount));
        checks.max_coupon_used = paidOrders.length > 0 && paidOrders.every((row) => {
          const coupon = task.coupons.find((item) => item.id === row.data.couponId);
          return coupon?.amount === maxAmount && row.data.discount === maxAmount;
        });
        checks.target_purchased = matchingOrders.some((row) => paid.has(String(row.data.orderId ?? "")));
      }

      if (task.scenarioId === "recovery") {
        if (task.recoveryFault === "network_error") {
          const failures = recordOf(records, "payment_failed").filter((row) => row.data.code === "network_error");
          checks.planned_fault_seen = failures.length > 0;
          checks.retried_same_order = failures.some((failure) =>
            matchingOrders.some((order) => order.data.orderId === failure.data.orderId
              && recordOf(records, "payment_succeeded").some((success) =>
                success.data.orderId === order.data.orderId && success.occurredAt > failure.occurredAt)));
        } else {
          const failures = recordOf(records, "order_failed").filter((row) => row.data.code === "out_of_stock");
          checks.planned_fault_seen = failures.length > 0;
          checks.substitute_purchased = paidOrders.some((row) => {
            const items = Array.isArray(row.data.items) ? row.data.items as Array<Record<string, unknown>> : [];
            return failures.some((failure) => failure.occurredAt < row.occurredAt) && items.some((item) => {
              const product = getProductById(String(item.productId ?? ""));
              return product?.categoryId === task.categoryId && product.id !== task.targetProductId;
            });
          });
        }
      }
    }

    const values = Object.values(checks);
    let status: TaskVerdict["status"] = "passed";
    if (values.some((value) => value === false)) {
      const hasTerminalAction = orderRows.length > 0 || recordOf(records, "comparison_answer").length > 0;
      status = hasTerminalAction ? "failed" : "incomplete";
    }
    if (task.scenarioId === "recovery" && checks.planned_fault_seen === false
      && (orderRows.length > 0 || recordOf(records, "payment_succeeded").length > 0)) {
      status = "indeterminate";
      reasons.push("Planned fault not observed");
    }
    for (const [key, value] of Object.entries(checks)) if (value === false) reasons.push(key);
    return {
      taskId: task.id, status, checks, qualityChecks,
      qualityPassed: Object.values(qualityChecks).every(Boolean), reasons,
      verifiedAt: current,
    };
  }

  return verifyTask;
}
