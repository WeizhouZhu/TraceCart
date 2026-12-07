import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskExecution } from "../../contracts/task";
import type { StoredSession } from "../../contracts/runtime";
import { products } from "./catalog";
import { registerCommerceRoutes, type CommerceRouteDependencies } from "./routes";

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

function fixture(task: TaskExecution | null = null, failed = false) {
  const app = Fastify();
  apps.push(app);
  const now = "2026-12-01T00:00:00.000Z";
  const session: StoredSession = {
    sessionId: "session-a", label: "script", collectionTaskId: task?.id ?? null,
    startedAt: now, endedAt: now, sourceIp: "digest", userAgent: "test",
    requestCount: 0, trajectoryCount: 0,
  };
  const records: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const dependencies: CommerceRouteDependencies = {
    now: () => now, carts: [], orders: [], payments: [],
    ensureCommerceSession: async () => session,
    findCommerceSession: (id) => id === session.sessionId ? session : undefined,
    taskForSession: () => task,
    hasOrderFailure: () => failed,
    recordResearch: (_session, kind, data) => { records.push({ kind, data }); },
    persistCarts: async () => {}, persistOrders: async () => {}, persistPayments: async () => {},
  };
  registerCommerceRoutes(app, dependencies);
  return { app, dependencies, records, session };
}

describe("commerce route dependency boundary", () => {
  it.each(["recovery", "recovery_stock"] as const)("renders %s stock failure without changing the shared product catalog", async (scenarioId) => {
    const target = products.find((product) => product.id === "product-12")!;
    const stock = target.variants.map((variant) => variant.stock);
    const { app } = fixture({ id: "task-a", scenarioId, recoveryFault: "out_of_stock", targetProductId: target.id, coupons: [] }, true);
    const response = await app.inject({ url: `/api/store/products/${encodeURIComponent(target.slug)}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().product.variants.every((variant: { stock: number }) => variant.stock === 0)).toBe(true);
    expect(target.variants.map((variant) => variant.stock)).toEqual(stock);
    expect(stock.some((count) => count > 0)).toBe(true);
  });

  it("checks assigned coupons before quoting and keeps the cart unchanged on rejection", async () => {
    const task: TaskExecution = { id: "task-a", scenarioId: "coupon", recoveryFault: null, targetProductId: "product-12", coupons: [{ id: "issued-coupon", amount: 500 }] };
    const { app, dependencies, records } = fixture(task);
    const target = products.find((product) => product.id === task.targetProductId)!;
    dependencies.carts.push({ sessionId: "session-a", updatedAt: "now", items: [{ id: "line", productId: target.id, variantId: target.variants[0].id, quantity: 1, selected: true, addedAt: "now" }] });
    const rejected = await app.inject({ method: "POST", url: "/api/store/checkout/quote", payload: { checkout: { couponCode: "not-issued" } } });
    expect(rejected.statusCode).toBe(400);
    expect(dependencies.carts[0].items).toHaveLength(1);
    expect(records).toHaveLength(0);
    const accepted = await app.inject({ method: "POST", url: "/api/store/checkout/quote", payload: { checkout: { couponCode: "issued-coupon" } } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().quote.discount).toBe(500);
  });

  it("hides planned payment outcomes and rejects access from another session", async () => {
    const { app, dependencies, session } = fixture();
    dependencies.payments.push({ id: "payment-a", orderId: "order-a", sessionId: "session-a", method: "qr", status: "pending", outcome: "network_error", amount: 100, createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2099-12-01T00:00:00.000Z" });
    const response = await app.inject({ url: "/api/payments/payment-a" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("outcome");
    expect(response.json()).not.toHaveProperty("sessionId");
    dependencies.payments[0].status = "cancelled";
    expect((await app.inject({ url: "/api/payments/payment-a" })).json()).not.toHaveProperty("outcome");
    dependencies.payments[0].status = "expired";
    const expired = (await app.inject({ url: "/api/payments/payment-a" })).json();
    expect(expired.outcome).toBe("expired");
    expect(expired).not.toHaveProperty("outcome", "network_error");
    session.sessionId = "session-b";
    expect((await app.inject({ url: "/api/payments/payment-a" })).statusCode).toBe(404);
  });

  it.each(["qr", "redirect", "quick-card"] as const)("支付方式 %s 可以切换并按方式返回结果", async (method) => {
    const { app, dependencies, records } = fixture({
      id: "purchase-test", scenarioId: "purchase", recoveryFault: null, targetProductId: "product-12", coupons: [],
    });
    dependencies.orders.push({
      id: "test-order", token: "test-token", sessionId: "session-a", idempotencyKey: "test-key",
      status: "awaiting_payment", createdAt: new Date().toISOString(), items: [],
      quote: { subtotal: 100, discount: 0, shipping: 0, total: 100 },
      checkout: { address: { recipient: "测试", phone: "10012345678", province: "广东省", city: "广州市", district: "天河区", detail: "测试地址" },
        deliveryMethod: "standard", couponCode: "", giftWrap: false, invoice: false, note: "" },
    });
    const create = (choice: string) => app.inject({ method: "POST", url: "/api/payments", payload: { orderId: "test-order", method: choice } });
    const initial = (await create("qr")).json();
    expect((await create("cod")).statusCode).toBe(400);
    expect(dependencies.payments).toHaveLength(1);
    expect(dependencies.payments[0].status).toBe("pending");
    const selected = (await create(method)).json();
    expect(selected.method).toBe(method);
    if (method !== "qr") expect(dependencies.payments.find(p=>p.id===initial.id)?.status).toBe("cancelled");
    const started = Date.now();
    const confirming = app.inject({ method: "POST", url: `/api/payments/${selected.id}/confirm` }).then(r => r.json());
    await expect.poll(async () => (await app.inject({ url: `/api/payments/${selected.id}` })).json().status).toBe("processing");
    expect((await confirming).status).toBe("succeeded");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(records.filter(row => row.kind === "payment_succeeded")).toHaveLength(1);
  }, 8000);

  it.each(["cancelled", "expired"] as const)("网络故障不能通过首个待付款会话%s绕过，失败终态保留后同单重试成功", async (firstTerminal) => {
    const task: TaskExecution = { id: "network-task", scenarioId: "recovery_network", recoveryFault: "network_error", targetProductId: "product-12", coupons: [] };
    const { app, dependencies, records } = fixture(task);
    dependencies.orders.push({
      id: "network-order", token: "test-token", sessionId: "session-a", idempotencyKey: "test-key",
      status: "awaiting_payment", createdAt: "2026-12-02T00:00:00Z", items: [],
      quote: { subtotal: 100, discount: 0, shipping: 0, total: 100 },
      checkout: { address: { recipient: "测试", phone: "13800138000", province: "广东省", city: "广州市", district: "天河区", detail: "测试地址" },
        deliveryMethod: "standard", couponCode: "", giftWrap: false, invoice: false, note: "" },
    });
    const create = () => app.inject({ method: "POST", url: "/api/payments", payload: { orderId: "network-order", method: "qr" } });
    const first = await create();
    expect(first.statusCode).toBe(201);
    expect(first.json()).not.toHaveProperty("outcome");
    const rejectedCod = await app.inject({ method: "POST", url: "/api/payments", payload: { orderId: "network-order", method: "cod" } });
    expect(rejectedCod.statusCode).toBe(400);
    expect(rejectedCod.json().message).toBe("支付方式无效");
    expect(dependencies.payments).toHaveLength(1);
    expect(dependencies.payments[0].status).toBe("pending");
    if (firstTerminal === "cancelled") {
      const cancelled = await app.inject({ method: "POST", url: `/api/payments/${first.json().id}/cancel` });
      expect(cancelled.json()).toMatchObject({ status: "cancelled" });
      expect(cancelled.json()).not.toHaveProperty("outcome");
    } else dependencies.payments[0].expiresAt = "2000-01-01T00:00:00Z";

    const second = await create();
    expect(second.statusCode).toBe(201);
    expect(dependencies.payments[0].status).toBe(firstTerminal);
    expect(second.json()).not.toHaveProperty("outcome");
    const failed = await app.inject({ method: "POST", url: `/api/payments/${second.json().id}/confirm` });
    expect(failed.json()).toMatchObject({ status: "failed", outcome: "network_error", errorCode: "network_error" });
    // 再取消已经失败的会话不能抹掉故障事实，也不能触发第二次预定网络故障。
    const cancelFailed = await app.inject({ method: "POST", url: `/api/payments/${second.json().id}/cancel` });
    expect(cancelFailed.json()).toMatchObject({ status: "failed", outcome: "network_error" });

    const third = await create();
    expect(third.statusCode).toBe(201);
    expect(third.json()).not.toHaveProperty("outcome");
    const succeeded = await app.inject({ method: "POST", url: `/api/payments/${third.json().id}/confirm` });
    expect(succeeded.json()).toMatchObject({ status: "succeeded", orderId: "network-order" });
    expect(dependencies.orders[0].status).toBe("paid");
    const cancelPaid = await app.inject({ method: "POST", url: `/api/payments/${third.json().id}/cancel` });
    expect(cancelPaid.statusCode).toBe(409);
    expect(dependencies.payments[2].status).toBe("succeeded");
    expect(records.filter(row => row.kind === "payment_created").map(row => row.data.attempt)).toEqual([1, 2, 3]);
    expect(records.filter(row => row.kind === "payment_failed")).toHaveLength(1);
    expect(records.filter(row => row.kind === "payment_succeeded")).toHaveLength(1);
  }, 12000);
});
