import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { Product } from "../../contracts/types";
import type { ResearchRecord } from "../../contracts/research";
import type { TaskInstance } from "../../contracts/task";
import { createTaskDefinitions, publicTask, TaskInputError } from "./scenarios";
import { createTaskVerifier, createTaskBusinessVerifier } from "./verifier";

const products: Product[] = ["alpha", "beta"].flatMap(categoryId => [1, 2, 3].map(index => ({
  id: `${categoryId}-${index}`, slug: `${categoryId}-${index}`, title: `${categoryId}商品${index}`,
  categoryId, brand: "测试品牌", subtitle: "", description: "", highlights: [], images: [], rating: 4.5,
  reviewCount: 0, soldCount: 0, badges: [], keywords: [], specifications: {}, reviews: [],
  variants: [{ id: `${categoryId}-${index}-variant`, skuCode: "test", attributes: {}, price: 1000, stock: 99 }],
})));
const definitions = createTaskDefinitions({
  siteBuild: "test-site", catalogHash: "test-catalog", targetProductId: "alpha-1",
  comparisonCategoryId: "alpha", purchaseCategoryId: "alpha", products,
  categories: [{ id: "alpha", name: "甲类" }, { id: "beta", name: "乙类" }],
});
const catalog = {
  getProductById: (id: string) => products.find(product => product.id === id),
  getProductBySlug: (slug: string) => products.find(product => product.slug === slug),
};
const verify = createTaskVerifier(catalog), business = createTaskBusinessVerifier(catalog);
const base = Date.parse("2026-12-02T00:00:00Z");
function issue(scenarioId: TaskInstance["scenarioId"], extra: { targetProductId?: string; targetQuantity?: number } = {}) {
  return definitions.issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId, batchId: "five-task-test", ...extra });
}
function fixture(task: TaskInstance, duration = 20000) {
  let id = 0;
  const rows: ResearchRecord[] = [];
  const add = (kind: string, data: Record<string, unknown>, time: number) => {
    const row: ResearchRecord = { id: `record-${++id}`, taskId: task.id, sessionId: "session", kind, occurredAt: new Date(base + time).toISOString(), data };
    rows.push(row); return row;
  };
  add("collection_started", {}, 0);
  add("request", { path: "/" }, 1);
  add("browser_snapshot", {}, 2);
  const compared = products.filter(product => product.categoryId === task.categoryId);
  if (task.scenarioId === "compare") compared.forEach((product, index) => add("product_view", { productId: product.id }, index * 6000));
  let sequence = 0;
  for (let tick = 0; tick <= 180; tick++) {
    const page = task.scenarioId === "compare" ? Math.min(2, Math.floor(tick / 60)) : 0;
    add("trajectory", {
      documentId: "document", sequence: ++sequence, pageViewId: `page-${page}`, eventType: "pointer_move",
      route: task.scenarioId === "compare" ? `/product/${compared[page].slug}` : "/",
      clientTimestamp: new Date(base + tick * 100).toISOString(),
      payloadJson: JSON.stringify({ documentId: "document", performanceNow: tick * 100, visibilityState: "visible", hasFocus: true }),
    }, tick * 100);
  }
  add("telemetry_batch", {
    firstSequence: 1, lastSequence: sequence, acceptedCount: sequence,
    droppedJson: JSON.stringify({ capacity: 0 }),
    pointerSamplingJson: JSON.stringify({ documentId: "document", mode: "fixed_interval", intervalMs: 100,
      frequencyHz: 10, sampled: sequence, timerTicks: sequence, skippedUnknownPosition: 0, skippedHidden: 0, delayedTicks: 0 }),
  }, 19000);
  add("collection_completed", { completionId: "final-completion", documents: [{ documentId: "document", finalSequence: sequence, eventCount: sequence }] }, duration);
  const order = (orderId: string, productId = task.targetProductId, quantity = task.targetQuantity ?? 1, extra: Record<string, unknown> = {}, time = 1000) => add("order_created", {
    orderId, items: [{ productId, quantity }], subtotal: quantity * 1000, ...extra,
  }, time);
  const pay = (orderId: string, time = 3000) => add("payment_succeeded", { orderId, method: "qr" }, time);
  return { rows, add, order, pay };
}

describe("人类随机下单商品",()=>{
  const stocked = products.map((product,index)=>({...product,variants:product.variants.map(variant=>({...variant,stock:index===0?1:index===3?0:5}))}));
  const randomDefinitions=createTaskDefinitions({siteBuild:"site",catalogHash:"catalog",targetProductId:"alpha-1",comparisonCategoryId:"alpha",purchaseCategoryId:"alpha",products:stocked});
  it.each(["purchase","coupon","recovery_network","recovery_stock"] as const)("%s随机选择可完成目标并冻结对应商品",scenarioId=>{
    for(let index=0;index<12;index++){
      const task=randomDefinitions.issueTask({label:"human",sourceSubtype:"human.manual",scenarioId,batchId:"random-human",targetProductId:"beta-1",...(scenarioId==="purchase"?{targetQuantity:3}:{})});
      const product=stocked.find(product=>product.id===task.targetProductId)!;
      expect(product).toBeDefined();expect(product.variants.some(variant=>variant.stock>=(scenarioId==="purchase"?3:1))).toBe(true);
      expect(task.targetProductId).not.toBe("beta-1");expect(task.targetQuantity).toBe(scenarioId==="purchase"?3:1);
      expect(task.categoryId).toBe(product.categoryId);expect(task.taskText).toContain(product.title);expect(task).not.toHaveProperty("dataVersion");
      if(scenarioId==="recovery_stock")expect(stocked.some(other=>other.id!==product.id&&other.categoryId===product.categoryId&&other.variants.some(variant=>variant.stock>=1))).toBe(true);
    }
  });
  it("缺货恢复不随机签发没有同类替代品的目标，无可用目录时明确拒绝",()=>{
    const isolated=[stocked[0],{...stocked[1],variants:stocked[1].variants.map(variant=>({...variant,stock:0}))},stocked[4]];
    const defs=createTaskDefinitions({siteBuild:"site",catalogHash:"catalog",targetProductId:"alpha-1",comparisonCategoryId:"alpha",purchaseCategoryId:"alpha",products:isolated});
    expect(()=>defs.issueTask({label:"human",sourceSubtype:"human.manual",scenarioId:"recovery_stock",batchId:"empty"})).toThrow(TaskInputError);
  });
  it("机器调用保留指定目标，不受人类随机规则影响",()=>{
    const task=randomDefinitions.issueTask({label:"script",sourceSubtype:"script.playwright",scenarioId:"purchase",batchId:"machine",targetProductId:"beta-3"});expect(task.targetProductId).toBe("beta-3");
  });
});

describe("五任务成功契约", () => {
  it("前置冻结随机大类、商品和数量，拒绝非法或不可满足的目标", () => {
    const compare = issue("compare");
    expect(["alpha", "beta"]).toContain(compare.categoryId);
    expect(compare.taskText).toContain(compare.categoryId === "alpha" ? "甲类" : "乙类");
    const purchase = issue("purchase", { targetProductId: "beta-2", targetQuantity: 3 });
    expect(purchase).toMatchObject({ categoryId: "beta", targetQuantity: 3, maxDurationSeconds: 300, foregroundRequired: true });
    expect(purchase).not.toHaveProperty("dataVersion");
    expect(() => issue("coupon", { targetQuantity: 2 })).toThrow(TaskInputError);
    expect(() => issue("purchase", { targetProductId: "missing" })).toThrow(TaskInputError);
    expect(() => issue("purchase", { targetQuantity: 0 })).toThrow(TaskInputError);
  });

  it("比较要求同大类三件不同详情的有效前台五秒且没有订单", () => {
    const task = issue("compare"), data = fixture(task);
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    data.order("forbidden");
    expect(verify(task, data.rows).checks.no_order).toBe(false);
    const insufficient = fixture(task).rows.filter(row => row.data.pageViewId !== "page-2");
    expect(verify(task, insufficient).checks.three_distinct_products_with_dwell).toBe(false);
  });

  it("普通购买允许中途失败，但正确数量必须在同一目标订单支付", () => {
    const task = issue("purchase", { targetQuantity: 2 }), data = fixture(task);
    data.order("target"); data.add("payment_failed", { orderId: "target", code: "network_error" }, 2000); data.pay("target");
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    const wrong = fixture(task); wrong.order("wrong", task.targetProductId, 1); wrong.pay("wrong");
    expect(business(task, wrong.rows).checks.target_purchased).toBe(false);
  });

  it("新版购买只接受在线支付，历史任务按原版本判定", () => {
    const task = issue("purchase"), data = fixture(task);
    expect(task.taskVersion).toBe("purchase-v3");
    expect(task.taskText).toContain("完成在线支付");
    data.order("target");
    data.add("payment_succeeded", { orderId: "target", method: "cod" }, 3000);
    expect(business(task, data.rows).checks.target_purchased).toBe(false);
    const previous = { ...task, taskVersion: "purchase-v2", taskText: "请完成结算（在线支付成功或确认货到付款）。" };
    expect(business(previous, data.rows).checks.target_purchased).toBe(true);
    expect(publicTask(previous).text).toBe("请完成在线支付。");
  });

  it("优惠券与目标购买必须属于同一支付订单，低价商品按合法抵扣封顶", () => {
    const task = issue("coupon"), maximum = Math.max(...task.coupons.map(coupon => coupon.amount));
    const largest = task.coupons.find(coupon => coupon.amount === maximum)!;
    const data = fixture(task); data.order("target", task.targetProductId, 1, { couponId: largest.id, discount: Math.min(1000, maximum) }); data.pay("target");
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    const wrong = fixture(task); wrong.order("target"); wrong.pay("target");
    const otherProduct = products.find(product => product.categoryId === "alpha" && product.id !== task.targetProductId)!;
    wrong.order("other", otherProduct.id, 1, { couponId: largest.id, discount: Math.min(1000, maximum) }); wrong.pay("other");
    expect(business(task, wrong.rows).checks.target_with_max_coupon_paid).toBe(false);
  });

  it("网络恢复要求原商品一件在失败的同一订单重试支付", () => {
    const task = issue("recovery_network"), data = fixture(task);
    data.order("original"); data.add("payment_failed", { orderId: "original", code: "network_error" }, 2000); data.pay("original");
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    const wrong = fixture(task); wrong.order("failed"); wrong.add("payment_failed", { orderId: "failed", code: "network_error" }, 2000); wrong.order("new"); wrong.pay("new");
    expect(business(task, wrong.rows).checks.retried_same_order).toBe(false);
  });

  it("库存恢复只认可实际缺货后同大类另一商品一件的支付", () => {
    const task = issue("recovery_stock", { targetProductId: "alpha-1" }), data = fixture(task);
    data.add("order_failed", { productId: task.targetProductId, code: "out_of_stock" }, 500);
    data.order("substitute", "alpha-2"); data.pay("substitute");
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    const wrong = fixture(task); wrong.add("order_failed", { productId: task.targetProductId, code: "out_of_stock" }, 500); wrong.order("other-category", "beta-2"); wrong.pay("other-category");
    expect(business(task, wrong.rows).checks.substitute_purchased).toBe(false);
  });

  it("只有开始结束之间的业务有效，超时或中途失焦不能通过", () => {
    const task = issue("purchase"), late = fixture(task, 300001); late.order("target"); late.pay("target");
    expect(verify(task, late.rows).checks.duration_limit).toBe(false);
    const blurred = fixture(task); blurred.order("target"); blurred.pay("target"); blurred.add("trajectory", { eventType: "window_blur", payloadJson: "{}" }, 4000);
    expect(verify(task, blurred.rows).checks.foreground_continuous).toBe(false);
    const preparation = fixture(task); preparation.order("before", task.targetProductId, 1, {}, -1000); preparation.pay("before", -500);
    expect(business(task, preparation.rows).checks.target_purchased).toBe(false);
  });

  it("缺少结束标记无效，已撤销的人类导航候选不代替最终结束", () => {
    const task = issue("purchase"), data = fixture(task); data.order("target"); data.pay("target");
    const candidate = data.rows.find(row => row.kind === "collection_completed")!;
    data.add("collection_resumed", { previousCompletionId: "final-completion" }, 21000);
    expect(verify(task, data.rows).checks.collection_started_and_completed).toBe(false);
    data.add("collection_completed", { completionId: "after-final-close" }, 22000);
    expect(verify(task, data.rows).checks.collection_started_and_completed).toBe(true);
    expect(verify(task, data.rows.filter(row => row !== candidate && row.kind !== "collection_completed")).status).not.toBe("passed");
  });

  it("只有HTTP首页请求的导航记录不撤销完成，真正的新文档活动仍撤销",()=>{
    const task=issue("purchase"),data=fixture(task);data.order("target");data.pay("target");
    data.add("collection_resumed",{previousCompletionId:"final-completion",documentId:"navigation"},21000);
    data.add("post_collection_request",{path:"/"},22000);
    expect(verify(task,data.rows).checks.collection_started_and_completed).toBe(true);
    data.add("trajectory",{documentId:"new-document",eventType:"client_ready"},23000);
    expect(verify(task,data.rows).checks.collection_started_and_completed).toBe(false);
  });

  it("Agent 的业务成功不依赖后置上下文，但最终质量必须有完整可恢复归档", () => {
    const task = { ...issue("purchase"), label: "ai" as const, sourceSubtype: "ai.visual_gui" }, data = fixture(task);
    data.order("target"); data.pay("target");
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: false });
    const content = JSON.stringify({ messages: [{ role: "assistant", content: "已完成正常购物" }] });
    const sha256 = createHash("sha256").update(content).digest("hex");
    data.add("agent_context_chunk", { runId: "run", sha256, partCount: 1, partIndex: 0, content }, 400000);
    data.add("agent_context_archive", { runId: "run", sha256, partCount: 1, byteCount: Buffer.byteLength(content) }, 400001);
    expect(verify(task, data.rows)).toMatchObject({ status: "passed", qualityPassed: true });
    // 后置上传耗时不计入 300 秒；损坏的分片不能靠归档标记冒充完成。
    expect(verify(task, data.rows).checks.duration_limit).toBe(true);
    const damaged = data.rows.map(row => row.kind === "agent_context_chunk" ? { ...row, data: { ...row.data, content: "{}" } } : row);
    expect(verify(task, damaged).qualityChecks.agent_context_archive).toBe(false);
  });
});
