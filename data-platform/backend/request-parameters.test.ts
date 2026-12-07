import { expect, test } from "vitest";
import { sanitizedRequestParameters } from "./request-parameters";
test("request parameters preserve business structure without credentials or personal text", () => {
  const result = sanitizedRequestParameters({ productId: "product-12", quantity: 2, search: "私人搜索", token: "secret",
    checkout: { address: { phone: "13800138000" }, note: "private", deliveryMethod: "standard" } });
  expect(result).toEqual({ productId: "product-12", quantity: 2, search: { type: "text", length: 4 }, checkout: { deliveryMethod: "standard" } });
  expect(JSON.stringify(result)).not.toMatch(/secret|13800138000|私人搜索|private/);
});
