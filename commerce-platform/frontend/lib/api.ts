import type { CartResponse, CatalogPayload, CheckoutDraft, Order, PaymentMethod, PaymentSession, Product, ProductResponse, ProductSuggestion, ProductVariantsResponse, SearchResponse, SessionInfo } from "../../../contracts/types";
import { startBrowserRequest, browserRequestHeaders, publishBrowserNetwork } from "../../../contracts/browser-page";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const context = startBrowserRequest();
  const headers = browserRequestHeaders(context, init?.headers);
  if (init?.body != null && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const detail = { method: init?.method ?? "GET", requestPath: path.split("?")[0] };
  publishBrowserNetwork(context, { ...detail, phase: "start" });
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "include", headers });
    publishBrowserNetwork(context, { ...detail, phase: "response", statusCode: response.status });
  } catch (error) {
    publishBrowserNetwork(context, { ...detail, phase: "error", errorType: error instanceof Error ? error.name : "Error" });
    throw error;
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: "请求失败" }));
    throw new Error(body.message ?? `请求失败（${response.status}）`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  session: () => request<Pick<SessionInfo, "sessionId">>("/api/session"),



  coupons: () => request<{ coupons: Array<{ id: string; amount: number }> }>("/api/store/coupons"),

  catalog: () => request<CatalogPayload>("/api/store/catalog"),

  searchProducts: (params: URLSearchParams) =>
    request<SearchResponse>("/api/store/search?" + params.toString()),

  suggestions: (query: string) =>
    request<{ items: ProductSuggestion[]; fetchedAt: string }>("/api/store/search/suggestions?q=" + encodeURIComponent(query)),

  product: (slug: string) =>
    request<ProductResponse>("/api/store/products/" + encodeURIComponent(slug)),

  productVariants: (slug: string) =>
    request<ProductVariantsResponse>("/api/store/products/" + encodeURIComponent(slug) + "/variants"),

  recommendations: (slug: string) =>
    request<{ items: Product[]; fetchedAt: string }>("/api/store/products/" + encodeURIComponent(slug) + "/recommendations"),

  cart: () => request<CartResponse>("/api/store/cart"),

  addCartItem: (productId: string, variantId: string, quantity: number) =>
    request<CartResponse>("/api/store/cart/items", {
      method: "POST",
      body: JSON.stringify({ productId, variantId, quantity }),
    }),

  updateCartItem: (itemId: string, patch: { quantity?: number; selected?: boolean }) =>
    request<CartResponse>("/api/store/cart/items/" + encodeURIComponent(itemId), {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  removeCartItem: (itemId: string) =>
    request<CartResponse>("/api/store/cart/items/" + encodeURIComponent(itemId), { method: "DELETE" }),

  clearCart: () => request<CartResponse>("/api/store/cart", { method: "DELETE" }),

  checkoutQuote: (checkout: Partial<CheckoutDraft>) =>
    request<CartResponse>("/api/store/checkout/quote", {
      method: "POST",
      body: JSON.stringify({ checkout }),
    }),

  createOrder: (payload: unknown) =>
    request<Order>("/api/orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listOrders: () => request<Order[]>("/api/orders"),

  getOrder: (token: string) => request<Order>(`/api/orders/${encodeURIComponent(token)}`),

  confirmReceipt: (token: string) =>
    request<Order>(`/api/orders/${encodeURIComponent(token)}/confirm-receipt`, {
      method: "POST",
      body: "{}",
    }),

  createPayment: (orderId: string, method: PaymentMethod) =>
    request<PaymentSession>("/api/payments", {
      method: "POST",
      body: JSON.stringify({ orderId, method }),
    }),

  getPayment: (paymentId: string) =>
    request<PaymentSession>(`/api/payments/${encodeURIComponent(paymentId)}`),

  confirmPayment: (paymentId: string) =>
    request<PaymentSession>(`/api/payments/${encodeURIComponent(paymentId)}/confirm`, {
      method: "POST",
      body: "{}",
    }),

  cancelPayment: (paymentId: string) =>
    request<PaymentSession>(`/api/payments/${encodeURIComponent(paymentId)}/cancel`, {
      method: "POST",
      body: "{}",
    }),

};
