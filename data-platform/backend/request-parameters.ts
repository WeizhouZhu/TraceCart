/** 业务请求参数最小化：凭据与个人字段整体剔除，文本仅记长度，业务标识可保留。 */
export function sanitizedRequestParameters(value: unknown, depth = 0): unknown {
  if (depth > 4) return null;
  if (value == null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return { type: "text", length: value.length };
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitizedRequestParameters(item, depth + 1));
  if (typeof value !== "object") return null;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (/password|secret|authorization|cookie|token|api.?key|phone|recipient|address|province|city|district|detail|note|email|card|cvv|csc/i.test(key)) continue;
    if (/^(productId|categoryId|couponId|couponCode|orderId|paymentId|method|sort|deliveryMethod)$/.test(key)
      && typeof item === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(item)) result[key] = item;
    else result[key] = sanitizedRequestParameters(item, depth + 1);
  }
  return result;
}
