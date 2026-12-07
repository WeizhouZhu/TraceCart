import type { CartItem, CartQuote, CheckoutDraft, Product } from "../../contracts/types";
import { brands, categories, comparisonPeerIds, getProductById, getProductBySlug, getVariant, products } from "./catalog";

export type SortMode = "relevance" | "sales" | "newest" | "price-asc" | "price-desc" | "rating";

export interface CatalogFilters {
  query?: string;
  category?: string;
  brands?: string[];
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  inStock?: boolean;
  sort?: SortMode;
}

export interface ValidatedCartItem {
  item: CartItem;
  product: Product;
  unitPrice: number;
  availableStock: number;
}

function normalized(value: string | undefined) {
  return value?.trim().toLocaleLowerCase("zh-CN") ?? "";
}

export function productPrice(product: Product) {
  return Math.min(...product.variants.map((variant) => variant.price));
}

export function searchCatalog(filters: CatalogFilters = {}) {
  const query = normalized(filters.query);
  let result = products.filter((product) => {
    const searchable = [
      product.title,
      product.subtitle,
      product.brand,
      product.description,
      ...product.keywords,
      ...product.highlights,
    ].join(" ").toLocaleLowerCase("zh-CN");
    const prices = product.variants.map((variant) => variant.price);
    return (!query || searchable.includes(query))
      && (!filters.category || product.categoryId === filters.category)
      && (!filters.brands?.length || filters.brands.includes(product.brand))
      && (filters.minPrice == null || Math.max(...prices) >= filters.minPrice)
      && (filters.maxPrice == null || Math.min(...prices) <= filters.maxPrice)
      && (filters.minRating == null || product.rating >= filters.minRating)
      && (!filters.inStock || product.variants.some((variant) => variant.stock > 0));
  });

  switch (filters.sort) {
    case "sales":
      result = result.sort((a, b) => b.soldCount - a.soldCount);
      break;
    case "newest":
      result = result.sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)));
      break;
    case "price-asc":
      result = result.sort((a, b) => productPrice(a) - productPrice(b));
      break;
    case "price-desc":
      result = result.sort((a, b) => productPrice(b) - productPrice(a));
      break;
    case "rating":
      result = result.sort((a, b) => b.rating - a.rating);
      break;
    default: {
      const inTitle = (product: Product) => Number(product.title.toLocaleLowerCase("zh-CN").includes(query));
      result = result.sort((a, b) => inTitle(b) - inTitle(a) || Number(Boolean(b.featured)) - Number(Boolean(a.featured)));
    }
  }
  return result;
}

export function getSuggestions(query: string) {
  const keyword = normalized(query);
  if (!keyword) return [];
  return products
    .filter((product) => [product.title, product.brand, ...product.keywords]
      .some((item) => item.toLocaleLowerCase("zh-CN").includes(keyword)))
    .slice(0, 6)
    .map((product) => ({
      id: product.id,
      slug: product.slug,
      title: product.title,
      brand: product.brand,
      price: productPrice(product),
      image: product.images[0],
    }));
}

export function recommendationsFor(product: Product) {
  const peers = comparisonPeerIds(product.id);
  return products
    .filter((candidate) => candidate.id !== product.id)
    .sort((a, b) => {
      const peerScore = Number(peers.includes(b.id)) - Number(peers.includes(a.id));
      const categoryScore = Number(b.categoryId === product.categoryId) - Number(a.categoryId === product.categoryId);
      return peerScore || categoryScore || b.rating - a.rating || b.soldCount - a.soldCount;
    })
    .slice(0, 5);
}

export function validateCartItems(items: CartItem[]) {
  const valid: ValidatedCartItem[] = [];
  const errors: string[] = [];
  for (const item of items) {
    const product = getProductById(item.productId);
    const variant = product && getVariant(product, item.variantId);
    if (!product || !variant) {
      errors.push(`商品项 ${item.id} 不存在`);
      continue;
    }
    const quantity = Math.max(1, Math.min(99, Math.trunc(Number(item.quantity) || 1)));
    if (variant.stock < quantity) {
      errors.push(`${product.title} 库存不足`);
      continue;
    }
    valid.push({
      item: { ...item, quantity },
      product,
      unitPrice: variant.price,
      availableStock: variant.stock,
    });
  }
  return { valid, errors };
}

export function calculateCartQuote(items: CartItem[], checkout?: Partial<CheckoutDraft>, assignedCouponAmount?: number): CartQuote {
  const selected = validateCartItems(items.filter((item) => item.selected)).valid;
  const subtotal = selected.reduce((sum, entry) => sum + entry.unitPrice * entry.item.quantity, 0);
  const discount = assignedCouponAmount !== undefined
    ? Math.min(assignedCouponAmount, subtotal)
    : subtotal >= 50_000 ? 4_000
    : checkout?.couponCode?.trim().toUpperCase() === "TRACE30" ? Math.min(3_000, subtotal) : 0;
  const shippingByMethod = {
    standard: subtotal >= 29_900 ? 0 : 1_800,
    "next-day": 1_800,
    scheduled: 2_600,
    pickup: 0,
  } as const;
  const shipping = subtotal === 0 ? 0 : shippingByMethod[checkout?.deliveryMethod ?? "standard"];
  const giftWrap = checkout?.giftWrap && subtotal > 0 ? 1_200 : 0;
  return { subtotal, discount, shipping, total: Math.max(0, subtotal - discount + shipping + giftWrap) };
}

export function publicCatalog() {
  return { categories, brands, products };
}

export { brands, categories, getProductById, getProductBySlug, getVariant, products };

