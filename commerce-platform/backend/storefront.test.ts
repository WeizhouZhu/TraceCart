import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { calculateCartQuote, getSuggestions, products, recommendationsFor, searchCatalog } from "./storefront";

describe("storefront backend", () => {
  it("publishes a different verified photo for each product", () => {
    const root = path.join(process.cwd(), "commerce-platform", "frontend", "public");
    const manifest = JSON.parse(readFileSync(path.join(root, "products/manifest.json"), "utf8")) as Array<{
      productId: string; image: string; source: string; sha256: string; width: number; height: number;
    }>;
    expect(manifest).toHaveLength(products.length);
    expect(new Set(products.map((product) => product.images[0])).size).toBe(products.length);
    expect(new Set(manifest.map((item) => item.sha256)).size).toBe(products.length);
    for (const product of products) {
      const item = manifest.find((entry) => entry.productId === product.id)!;
      expect(product.images).toEqual([item.image]);
      expect(product.variants.every((variant) => variant.image === item.image)).toBe(true);
      expect(item.source).toMatch(/^https:\/\//);
      expect(Math.min(item.width, item.height)).toBeGreaterThanOrEqual(200);
      expect(createHash("sha256").update(readFileSync(path.join(root, item.image))).digest("hex")).toBe(item.sha256);
    }
  });
  it("reports the available reviews and their average consistently in catalog", () => {
    for (const product of products) {
      expect(product.reviewCount).toBe(product.reviews.length);
      const average = product.reviews.reduce((sum, review) => sum + review.rating, 0) / product.reviews.length;
      expect(product.rating).toBe(Number(average.toFixed(1)));
    }
  });
  it("searches and filters the server-side catalog", () => {
    expect(searchCatalog({ query: "耳机" }).some((product) => product.title.includes("耳机"))).toBe(true);
    const result = searchCatalog({ category: "computing", maxPrice: 100_000 });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((product) => product.categoryId === "computing")).toBe(true);
    expect(getSuggestions("Aurora")[0]?.brand).toBe("Aurora");
  });

  it("keeps the unavailable recovery fixture deterministic", () => {
    const product = products.find((item) => item.id === "product-20");
    expect(product?.title).toBe("RestLab 助眠香氛机");
    expect(product?.categoryId).toBe("wellness");
    expect(product?.variants.length).toBeGreaterThan(0);
    expect(product?.variants.every((variant) => variant.stock === 0)).toBe(true);
  });

  it.each([
    ["头戴耳机", "digital", "product-1", "续航", 6],
    ["咖啡豆", "grocery", "product-31", "烘焙度", 6],
    ["机械键盘", "computing", "product-7", "配列", 6],
    ["鼠标", "computing", "product-8", "DPI", 6],
    ["台灯", "home", "product-12", "色温", 6],
    ["蓝牙音箱", "digital", "product-2", "功率", 4],
    ["缓震跑鞋", "outdoor", "product-21", "中底", 4],
    ["通勤双肩包", "fashion", "product-26", "容量", 4],
    ["吹风机", "wellness", "product-17", "功率", 4],
    ["效率手账", "books", "product-37", "页数", 4],
  ])("offers comparable, purchasable %s models", (query, category, originalId, specification, count) => {
    const peers = searchCatalog({ query, category, inStock: true });
    expect(peers.map((product) => product.id)).toContain(originalId);
    expect(peers.every((product) => product.title.includes(query) && product.specifications[specification])).toBe(true);
    expect(peers).toHaveLength(count);
    expect(new Set(peers.map((product) => product.id)).size).toBe(count);
    expect(new Set(peers.map((product) => product.variants[0]?.price)).size).toBe(count);
    for (const peer of peers) {
      expect(recommendationsFor(peer).slice(0, count - 1).map((product) => product.id).sort())
        .toEqual(peers.filter((product) => product.id !== peer.id).map((product) => product.id).sort());
    }
  });

  it("validates cart pricing on the server", () => {
    const product = products[0];
    const variant = product.variants[0];
    const item = {
      id: "line-1",
      productId: product.id,
      variantId: variant.id,
      quantity: 2,
      selected: true,
      addedAt: new Date().toISOString(),
    };
    const quote = calculateCartQuote([item], {
      deliveryMethod: "next-day",
      couponCode: "TRACE30",
      giftWrap: true,
    });
    expect(quote.subtotal).toBe(variant.price * 2);
    expect(quote.shipping).toBe(1800);
    expect(quote.total).toBe(quote.subtotal - quote.discount + quote.shipping + 1200);
  });

});
