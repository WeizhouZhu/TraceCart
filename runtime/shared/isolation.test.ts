import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { surfaceRoutes } from "./surface";
import { publicPayment } from "../../commerce-platform/backend/public-payment";
import type { PaymentSession } from "../../contracts/types";

describe("service boundaries", () => {
  it("never registers signing/admin handlers on the collection process", async () => {
    for (const surface of ["storefront", "control"] as const) {
      const app = Fastify();
      const routes = surfaceRoutes(app, surface);
      routes.post("/api/collect", async () => ({ signed: true }));
      routes.get("/api/admin/tasks", async () => []);
      routes.post("/api/claim", async () => ({ claimed: true }));
      expect((await app.inject({ method: "POST", url: "/api/collect" })).statusCode).toBe(surface === "control" ? 200 : 404);
      expect((await app.inject({ url: "/api/admin/tasks" })).statusCode).toBe(surface === "control" ? 200 : 404);
      expect((await app.inject({ method: "POST", url: "/api/claim" })).statusCode).toBe(surface === "storefront" ? 200 : 404);
      await app.close();
    }
  });
  it("does not disclose planned payment failure or internal fields before completion", () => {
    const payment = { id: "p", orderId: "o", method: "qr", status: "pending", outcome: "network_error",
      amount: 100, createdAt: "now", expiresAt: "later", sessionId: "secret", hiddenPlan: "secret" };
    const pending = publicPayment(payment as PaymentSession);
    expect(pending).not.toHaveProperty("outcome");
    expect(pending).not.toHaveProperty("sessionId");
    expect(pending).not.toHaveProperty("hiddenPlan");
    expect(publicPayment({ ...payment, status: "failed" } as PaymentSession).outcome).toBe("network_error");
  });
});
