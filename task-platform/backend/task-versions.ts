export const TASK_VERSIONS = {
  compare: "compare-v3",
  purchase: "purchase-v3",
  coupon: "coupon-v3",
  recovery_network: "recovery-network-v1",
  recovery_stock: "recovery-stock-v2",
  recovery: "recovery-v1",
} as const;

export const PREVIOUS_CHECKOUT_TASK_VERSIONS = {
  compare: undefined,
  purchase: "purchase-v2",
  coupon: "coupon-v2",
  recovery_network: undefined,
  recovery_stock: "recovery-stock-v1",
} as const;
