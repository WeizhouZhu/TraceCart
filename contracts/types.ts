// 前后端共用的数据形状；仅描述契约，不包含服务启动或持久化逻辑。
export type ActorLabel = "human" | "script" | "ai";

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
  accent: string;
}

export interface ProductVariant {
  id: string;
  skuCode: string;
  attributes: Record<string, string>;
  price: number;
  compareAtPrice?: number;
  stock: number;
  image?: string;
}

export interface Review {
  id: string;
  author: string;
  rating: number;
  title: string;
  content: string;
  date: string;
  tags: string[];
}

export interface Product {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  brand: string;
  categoryId: string;
  description: string;
  highlights: string[];
  images: string[];
  variants: ProductVariant[];
  rating: number;
  reviewCount: number;
  soldCount: number;
  badges: string[];
  keywords: string[];
  specifications: Record<string, string>;
  reviews: Review[];
  featured?: boolean;
  isNew?: boolean;
}

export interface CartItem {
  id: string;
  productId: string;
  variantId: string;
  quantity: number;
  selected: boolean;
  addedAt: string;
}

export interface CartQuote {
  subtotal: number;
  discount: number;
  shipping: number;
  total: number;
}

export interface Address {
  recipient: string;
  phone: string;
  province: string;
  city: string;
  district: string;
  detail: string;
}

export interface CheckoutDraft {
  address: Address;
  deliveryMethod: "standard" | "next-day" | "scheduled" | "pickup";
  couponCode: string;
  giftWrap: boolean;
  invoice: boolean;
  note: string;
}

export const PAYMENT_METHODS = ["qr", "redirect", "quick-card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return PAYMENT_METHODS.some(method => method === value);
}
export type PaymentStatus =
  | "created"
  | "pending"
  | "processing"
  | "succeeded"
  | "failed"
  | "expired"
  | "cancelled";

export interface PaymentSession {
  id: string;
  orderId: string;
  method: PaymentMethod | "cod"; // 已归档订单的支付记录仍保留原方式。
  status: PaymentStatus;
  outcome: "succeeded" | "insufficient_funds" | "network_error" | "expired";
  amount: number;
  createdAt: string;
  expiresAt: string;
  errorCode?: string;
}

export type OrderStatus = "awaiting_payment" | "paid" | "shipped" | "completed" | "cancelled";

export interface Order {
  id: string;
  token: string;
  items: CartItem[];
  quote: CartQuote;
  checkout: CheckoutDraft;
  status: OrderStatus;
  createdAt: string;
  statusUpdatedAt?: string;
  paidAt?: string;
  shippedAt?: string;
  completedAt?: string;
  paymentId?: string;
}

export interface SessionInfo {
  sessionId: string;
  label: ActorLabel | null;
  collectionTaskId: string | null;
  sourceSubtype?: string | null;
  taskType?: string | null;
  scenarioId?: string | null;
  experimentId?: string | null;
  runnerId?: string | null;
}

export interface TelemetryEvent {
  id: string;
  pageViewId: string;
  sequence: number;
  eventType: string;
  clientTimestamp: string;
  route: string;
  payload: Record<string, unknown>;
}


export interface CatalogPayload {
  categories: Category[];
  brands: string[];
  products: Product[];
  fetchedAt: string;
}

export interface ProductSuggestion {
  id: string;
  slug: string;
  title: string;
  brand: string;
  price: number;
  image: string;
}

export interface SearchResponse {
  items: Product[];
  total: number;
  fetchedAt: string;
}

export interface CartResponse {
  items: CartItem[];
  quote: CartQuote;
  updatedAt: string;
  validatedAt?: string;
}

export interface ProductResponse {
  product: Product;
  fetchedAt: string;
}

export interface ProductVariantsResponse {
  productId: string;
  variants: ProductVariant[];
  fetchedAt: string;
}
