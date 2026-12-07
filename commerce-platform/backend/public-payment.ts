import type { PaymentSession } from "../../contracts/types";

// 支付完成之前不返回预定结果，参与者只能看到实际执行后的支付状态。
export function publicPayment(payment: PaymentSession) {
  // 取消和超时不是预设故障的执行结果，不能泄漏尚未执行的计划。
  const terminal = ["succeeded", "failed"].includes(payment.status);
  return {
    id: payment.id, orderId: payment.orderId, method: payment.method,
    status: payment.status, amount: payment.amount, createdAt: payment.createdAt,
    expiresAt: payment.expiresAt,
    ...(terminal ? { outcome: payment.outcome, errorCode: payment.errorCode }
      : payment.status === "expired" ? { outcome: "expired" as const, errorCode: "expired" } : {}),
  };
}
