import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { isPaymentMethod, type CheckoutDraft, type Order, type PaymentSession, type Product } from "../../contracts/types";
import type { RequestBodyOrder, StoredCart, StoredOrder, StoredPayment, StoredSession, TraceRequest } from "../../contracts/runtime";
import type { TaskExecution } from "../../contracts/task";
import { advanceOrderLifecycle, confirmOrderReceipt, markOrderPaid } from "./order-lifecycle";
import { publicPayment } from "./public-payment";
import { calculateCartQuote, getProductBySlug, getSuggestions, publicCatalog, recommendationsFor, searchCatalog, validateCartItems } from "./storefront";

/** 商城只依赖执行条件、会话和证据写入端口，不加载任务或采集平台的服务代码。 */
export interface CommerceRouteDependencies {
  now(): string;
  carts: StoredCart[];
  orders: StoredOrder[];
  payments: StoredPayment[];
  ensureCommerceSession(request: TraceRequest, reply: FastifyReply): Promise<StoredSession>;
  findCommerceSession(sessionId: string | undefined): StoredSession | undefined;
  taskForSession(session: StoredSession): TaskExecution | null;
  hasOrderFailure(taskId: string, code?: string): boolean;
  recordResearch(session: StoredSession, kind: string, data: Record<string, unknown>): unknown;
  persistCarts(sessionId: string): Promise<void>;
  persistOrders(sessionId: string): Promise<void>;
  persistPayments(sessionId: string): Promise<void>;
}

export function registerCommerceRoutes(routes: FastifyInstance, dependencies: CommerceRouteDependencies) {
  const { now, carts, orders, payments, ensureCommerceSession, findCommerceSession,
    taskForSession, hasOrderFailure, recordResearch, persistCarts, persistOrders, persistPayments } = dependencies;

  // 缺货恢复只改变当前会话的商品视图，不改写全局商品目录和其他参与者的库存。
  function visibleProduct(session: StoredSession, product: Product): Product {
    const task = taskForSession(session);
    if (!task || task.recoveryFault !== "out_of_stock" || product.id !== task.targetProductId) return product;
    return hasOrderFailure(task.id, "out_of_stock")
      ? { ...product, variants: product.variants.map((variant) => ({ ...variant, stock: 0 })) }
      : product;
  }

  function cartFor(sessionId: string) {
    let cart = carts.find((item) => item.sessionId === sessionId);
    if (!cart) {
      cart = { sessionId, items: [], updatedAt: now() };
      carts.push(cart);
    }
    return cart;
  }

  function assignedCoupon(session: StoredSession, code: string | undefined) {
    const task = taskForSession(session);
    if (task?.scenarioId !== "coupon") return null;
    return task.coupons.find((coupon) => coupon.id === code) ?? null;
  }

  function couponCodeValid(session: StoredSession, code: string | undefined) {
    if (!session.collectionTaskId) return true;
    const task = taskForSession(session);
    if (task?.scenarioId !== "coupon") return !code;
    return !code || Boolean(assignedCoupon(session, code));
  }

  function cartResponse(cart: StoredCart, checkout?: Partial<CheckoutDraft>) {
    const session = findCommerceSession(cart.sessionId);
    const coupon = session ? assignedCoupon(session, checkout?.couponCode) : null;
    return {
      items: cart.items,
      quote: calculateCartQuote(cart.items, checkout, coupon?.amount),
      updatedAt: cart.updatedAt,
    };
  }

  // 公开会话接口只返回随机会话标识，不返回来源、任务或隐藏条件。
  routes.get("/api/session", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    return { sessionId: session.sessionId };
  });

  routes.get("/api/store/coupons", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const task = taskForSession(session);
    return { coupons: task?.scenarioId === "coupon" ? task.coupons : [] };
  });

  routes.get("/api/store/catalog", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const catalog = publicCatalog();
    return { ...catalog, products: catalog.products.map((product) => visibleProduct(session, product)), fetchedAt: now() };
  });

  routes.get("/api/store/search", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const query = request.query as Record<string, string | undefined>;
    const number = (value: string | undefined, multiplier = 1) => {
      const result = Number(value);
      return Number.isFinite(result) && result > 0 ? result * multiplier : undefined;
    };
    const items = searchCatalog({
      query: query.q,
      category: query.category,
      brands: query.brands?.split(",").map((item) => item.trim()).filter(Boolean),
      minPrice: number(query.minPrice, 100),
      maxPrice: number(query.maxPrice, 100),
      minRating: number(query.minRating),
      inStock: query.inStock === "true",
      sort: ["relevance", "sales", "newest", "price-asc", "price-desc", "rating"].includes(query.sort ?? "")
        ? query.sort as "relevance" | "sales" | "newest" | "price-asc" | "price-desc" | "rating"
        : "relevance",
    });
    return { items: items.map((product) => visibleProduct(session, product)), total: items.length, fetchedAt: now() };
  });

  routes.get("/api/store/search/suggestions", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { q = "" } = request.query as { q?: string };
    const blocked = taskForSession(session);
    const items = getSuggestions(q).filter((item) => !blocked || blocked.recoveryFault !== "out_of_stock" || item.id !== blocked.targetProductId
      || !hasOrderFailure(blocked.id));
    return { items, fetchedAt: now() };
  });

  routes.get("/api/store/products/:slug", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { slug } = request.params as { slug: string };
    const product = getProductBySlug(slug);
    if (!product) return reply.code(404).send({ message: "商品不存在" });
    recordResearch(session, "product_view", { productId: product.id });
    return { product: visibleProduct(session, product), fetchedAt: now() };
  });

  routes.get("/api/store/products/:slug/variants", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { slug } = request.params as { slug: string };
    const product = getProductBySlug(slug);
    if (!product) return reply.code(404).send({ message: "商品不存在" });
    return { productId: product.id, variants: visibleProduct(session, product).variants, fetchedAt: now() };
  });

  routes.get("/api/store/products/:slug/recommendations", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { slug } = request.params as { slug: string };
    const product = getProductBySlug(slug);
    if (!product) return reply.code(404).send({ message: "商品不存在" });
    return { items: recommendationsFor(product).map((item) => visibleProduct(session, item)), fetchedAt: now() };
  });

  routes.get("/api/store/cart", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    return cartResponse(cartFor(session.sessionId));
  });


  routes.post("/api/store/cart/items", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const body = (request.body ?? {}) as { productId?: string; variantId?: string; quantity?: number };
    const product = publicCatalog().products.find((item) => item.id === body.productId);
    const variant = product?.variants.find((item) => item.id === body.variantId);
    const quantity = Math.max(1, Math.min(99, Math.trunc(Number(body.quantity) || 1)));
    if (!product || !variant) return reply.code(404).send({ message: "商品或规格不存在" });
    const cart = cartFor(session.sessionId);
    const existing = cart.items.find((item) => item.productId === product.id && item.variantId === variant.id);
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > variant.stock) return reply.code(409).send({ message: "商品库存不足" });
    if (existing) {
      existing.quantity = nextQuantity;
      existing.selected = true;
    } else {
      cart.items.push({
        id: randomUUID(),
        productId: product.id,
        variantId: variant.id,
        quantity,
        selected: true,
        addedAt: now(),
      });
    }
    cart.updatedAt = now();
    await persistCarts(session.sessionId);
    return reply.code(201).send(cartResponse(cart));
  });

  routes.patch("/api/store/cart/items/:itemId", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { itemId } = request.params as { itemId: string };
    const body = (request.body ?? {}) as { quantity?: number; selected?: boolean };
    const cart = cartFor(session.sessionId);
    const item = cart.items.find((entry) => entry.id === itemId);
    if (!item) return reply.code(404).send({ message: "购物车商品不存在" });
    if (body.quantity != null) {
      const quantity = Math.max(1, Math.min(99, Math.trunc(Number(body.quantity) || 1)));
      const validation = validateCartItems([{ ...item, quantity }]);
      if (validation.errors.length) return reply.code(409).send({ message: validation.errors[0] });
      item.quantity = quantity;
    }
    if (typeof body.selected === "boolean") item.selected = body.selected;
    cart.updatedAt = now();
    await persistCarts(session.sessionId);
    return cartResponse(cart);
  });

  routes.delete("/api/store/cart/items/:itemId", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { itemId } = request.params as { itemId: string };
    const cart = cartFor(session.sessionId);
    cart.items = cart.items.filter((item) => item.id !== itemId);
    cart.updatedAt = now();
    await persistCarts(session.sessionId);
    return cartResponse(cart);
  });

  routes.delete("/api/store/cart", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const cart = cartFor(session.sessionId);
    cart.items = [];
    cart.updatedAt = now();
    await persistCarts(session.sessionId);
    return cartResponse(cart);
  });

  routes.post("/api/store/checkout/quote", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const body = (request.body ?? {}) as { checkout?: Partial<CheckoutDraft> };
    if (!couponCodeValid(session, body.checkout?.couponCode)) return reply.code(400).send({ message: "优惠券不可用" });
    const cart = cartFor(session.sessionId);
    const validation = validateCartItems(cart.items.filter((item) => item.selected));
    if (validation.errors.length) return reply.code(409).send({ message: validation.errors[0] });
    return { ...cartResponse(cart, body.checkout), validatedAt: now() };
  });

  routes.post("/api/orders", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const body = (request.body ?? {}) as RequestBodyOrder;
    if (!body.checkout) return reply.code(400).send({ message: "订单信息不完整" });
    if (!couponCodeValid(session, body.checkout.couponCode)) return reply.code(400).send({ message: "优惠券不可用" });
    // 同一幂等键只创建一张订单，重试不会产生重复业务证据。
    const prior = body.idempotencyKey
      ? orders.find((order) => order.sessionId === session.sessionId && order.idempotencyKey === body.idempotencyKey)
      : undefined;
    if (prior) return publicOrder(prior);

    const cart = cartFor(session.sessionId);
    const selectedCartItems = cart.items.filter((item) => item.selected);
    const submittedItems = Array.isArray(body.items) ? body.items.filter((item) => item.selected) : [];
    const sourceItems = selectedCartItems.length ? selectedCartItems : submittedItems;
    if (!sourceItems.length) return reply.code(400).send({ message: "请选择需要结算的商品" });
    const task = taskForSession(session);
    if (task?.recoveryFault === "out_of_stock"
      && sourceItems.some((item) => item.productId === task.targetProductId)) {
      recordResearch(session, "order_failed", { code: "out_of_stock", productId: task.targetProductId });
      return reply.code(409).send({ message: "商品库存不足，请选择其他商品" });
    }
    const validation = validateCartItems(sourceItems);
    if (validation.errors.length) return reply.code(409).send({ message: validation.errors[0] });
    const verifiedItems = validation.valid.map((entry) => entry.item);
    const coupon = assignedCoupon(session, body.checkout.couponCode);
    // 金额和库存以商城服务端目录重新计算，不信任浏览器提交的报价。
    const verifiedQuote = calculateCartQuote(verifiedItems, body.checkout, coupon?.amount);

    const id = "TC" + Date.now().toString().slice(-10) + Math.floor(Math.random() * 90 + 10);
    const order: StoredOrder = {
      id,
      token: randomBytes(18).toString("base64url"),
      items: verifiedItems,
      quote: verifiedQuote,
      checkout: body.checkout,
      status: "awaiting_payment",
      createdAt: now(),
      statusUpdatedAt: now(),
      sessionId: session.sessionId,
      idempotencyKey: body.idempotencyKey || randomUUID(),
    };
    orders.push(order);
    const checkedOutIds = new Set(verifiedItems.map((item) => item.id));
    cart.items = cart.items.filter((item) => !checkedOutIds.has(item.id));
    cart.updatedAt = now();
    await Promise.all([persistOrders(session.sessionId), persistCarts(session.sessionId)]);
    recordResearch(session, "order_created", {
      orderId: order.id, items: order.items.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity })),
      subtotal: verifiedQuote.subtotal, discount: verifiedQuote.discount,
      couponId: coupon?.id ?? null, total: verifiedQuote.total,
    });
    return reply.code(201).send(publicOrder(order));
  });

  routes.get("/api/orders", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const sessionOrders = orders.filter((item) => item.sessionId === session.sessionId);
    const changed = sessionOrders.map((order) => advanceOrderLifecycle(order)).some(Boolean);
    if (changed) await persistOrders(session.sessionId);
    return sessionOrders.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(publicOrder);
  });
  routes.get("/api/orders/:key", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { key } = request.params as { key: string };
    const order = orders.find((item) => (item.id === key || item.token === key) && item.sessionId === session.sessionId);
    if (!order) return reply.code(404).send({ message: "订单不存在或不属于当前匿名会话" });
    if (advanceOrderLifecycle(order)) await persistOrders(session.sessionId);
    return publicOrder(order);
  });
  routes.post("/api/orders/:key/confirm-receipt", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { key } = request.params as { key: string };
    const order = orders.find((item) => (item.id === key || item.token === key) && item.sessionId === session.sessionId);
    if (!order) return reply.code(404).send({ message: "订单不存在或不属于当前匿名会话" });
    const advanced = advanceOrderLifecycle(order);
    if (order.status === "completed") {
      if (advanced) await persistOrders(session.sessionId);
      return publicOrder(order);
    }
    if (!confirmOrderReceipt(order)) return reply.code(409).send({ message: "订单发货后才能确认收货" });
    await persistOrders(session.sessionId);
    return publicOrder(order);
  });
  function publicOrder(order: StoredOrder): Order {
    const { sessionId: _sessionId, idempotencyKey: _idempotencyKey, ...result } = order;
    return result;
  }
  function chooseOutcome(): PaymentSession["outcome"] {
    const value = Math.random();
    if (value < 0.8) return "succeeded";
    if (value < 0.9) return "insufficient_funds";
    if (value < 0.96) return "network_error";
    return "expired";
  }
  routes.post("/api/payments", async (request: TraceRequest, reply) => {
    const body = (request.body ?? {}) as { orderId?: string; method?: unknown };
    const method = body.method === undefined ? "qr" : body.method;
    if (!isPaymentMethod(method)) return reply.code(400).send({ message: "支付方式无效" });
    const session = await ensureCommerceSession(request, reply);
    const order = orders.find((item) => item.id === body.orderId && item.sessionId === session.sessionId);
    if (!order) return reply.code(404).send({ message: "找不到需要支付的订单" });
    if (order.status !== "awaiting_payment") return reply.code(409).send({ message: "订单已完成支付" });
    const task = taskForSession(session);
    const existing = payments.find((item) => item.orderId === order.id && item.sessionId === session.sessionId
      && (item.status === "pending" || item.status === "processing"));
    if (task && existing && Date.now() >= Date.parse(existing.expiresAt)) {
      existing.status = "expired";
      existing.errorCode = "expired";
      await persistPayments(session.sessionId);
    } else if (existing?.status === "processing" || existing?.method === method) return publicPayment(existing);
    else if (existing) { existing.status = "cancelled"; existing.errorCode = "cancelled"; }
    const attempts = payments.filter((item) => item.orderId === order.id && item.sessionId === session.sessionId).length;
    // 取消或过期的待付款会话不等于实际遇到故障；必须确认一次网络失败后才放行重试。
    const networkFailureObserved = payments.some((item) => item.orderId === order.id
      && item.sessionId === session.sessionId && item.status === "failed" && item.errorCode === "network_error");
    // 仅在服务端执行已冻结的故障条件，公开支付响应不提前暴露结果。
    const outcome = task
      ? task.recoveryFault === "network_error" && !networkFailureObserved
        ? "network_error" : "succeeded"
      : chooseOutcome();
    const createdAt = new Date();
    const payment: StoredPayment = {
      id: randomUUID(), orderId: order.id, method, status: "pending",
      outcome, amount: order.quote.total, createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + 2 * 60_000).toISOString(), sessionId: session.sessionId,
    };
    payments.push(payment);
    order.paymentId = payment.id;
    await Promise.all([persistPayments(session.sessionId), persistOrders(session.sessionId)]);
    recordResearch(session, "payment_created", { paymentId: payment.id, orderId: order.id, method, attempt: attempts + 1 });
    return reply.code(201).send(publicPayment(payment));
  });

  routes.get("/api/payments/:paymentId", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { paymentId } = request.params as { paymentId: string };
    const payment = payments.find((item) => item.id === paymentId && item.sessionId === session.sessionId);
    if (!payment) return reply.code(404).send({ message: "支付会话不存在" });
    if (payment.status === "pending" && Date.now() >= Date.parse(payment.expiresAt)) {
      payment.status = "expired";
      payment.errorCode = "expired";
      await persistPayments(session.sessionId);
    }
    return publicPayment(payment);
  });
  routes.post("/api/payments/:paymentId/confirm", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { paymentId } = request.params as { paymentId: string };
    const payment = payments.find((item) => item.id === paymentId && item.sessionId === session.sessionId);
    if (!payment) return reply.code(404).send({ message: "支付会话不存在" });
    if (payment.status !== "pending") return publicPayment(payment);
    if (Date.now() >= Date.parse(payment.expiresAt)) {
      payment.status = "expired";
      payment.errorCode = "expired";
      await persistPayments(session.sessionId);
      return publicPayment(payment);
    }
    payment.status = "processing";
    await new Promise<void>(resolve => setTimeout(resolve, 1000 + Math.floor(Math.random() * 2001)));
    if (payment.status !== "processing") return publicPayment(payment);
    if (payment.outcome === "succeeded") {
      payment.status = "succeeded";
      const order = orders.find((item) => item.id === payment.orderId);
      if (order) { markOrderPaid(order); order.paymentId = payment.id; await persistOrders(session.sessionId) }
      recordResearch(session, "payment_succeeded", { paymentId: payment.id, orderId: payment.orderId, method: payment.method });
    } else if (payment.outcome === "expired") {
      payment.status = "expired";
      payment.errorCode = "expired";
    } else {
      payment.status = "failed";
      payment.errorCode = payment.outcome;
      recordResearch(session, "payment_failed", { paymentId: payment.id, orderId: payment.orderId, code: payment.outcome });
    }
    await persistPayments(session.sessionId);
    return publicPayment(payment);
  });
  routes.post("/api/payments/:paymentId/cancel", async (request: TraceRequest, reply) => {
    const session = await ensureCommerceSession(request, reply);
    const { paymentId } = request.params as { paymentId: string };
    const payment = payments.find((item) => item.id === paymentId && item.sessionId === session.sessionId);
    if (!payment) return reply.code(404).send({ message: "支付会话不存在" });
    // 终态不可被取消改写，尤其不能抹掉已经真实发生的网络错误证据。
    if (payment.status === "succeeded") return reply.code(409).send({ message: "已支付成功的会话不能取消" });
    if (["failed", "expired", "cancelled"].includes(payment.status)) return publicPayment(payment);
    payment.status = "cancelled";
    payment.errorCode = "cancelled";
    await persistPayments(session.sessionId);
    return publicPayment(payment);
  });
}
