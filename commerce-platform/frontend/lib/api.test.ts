import { afterEach, expect, test, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

test("a slow request retains its origin page after navigation and a failed request has an error event", async () => {
  const attributes = new Map<string, string>();
  const location = { pathname: "/product/a", search: "" };
  const events: Array<Record<string, any>> = [];
  vi.stubGlobal("document", { documentElement: { getAttribute: (k: string) => attributes.get(k),
    setAttribute: (k: string, v: string) => attributes.set(k, v) }, querySelector: () => null });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init: { detail: string }) {} get detail() { return this.init.detail; } });
  vi.stubGlobal("window", { location, dispatchEvent: (event: CustomEvent<string>) => {
    if (event.type === "browser-request-lifecycle") events.push(JSON.parse(event.detail)); return true;
  } });
  let complete!: (value: Response) => void;
  const sent: Array<Headers> = [];
  vi.stubGlobal("fetch", (_path: string, init: RequestInit) => {
    sent.push(new Headers(init.headers));
    if (sent.length === 1) return new Promise<Response>(resolve => { complete = resolve; });
    return Promise.reject(new TypeError("secret network details"));
  });
  const { api } = await import("./api");
  const slow = api.product("a");
  location.pathname = "/cart";
  await expect(api.cart()).rejects.toThrow("secret network details");
  complete(new Response(JSON.stringify({ product: {} }), { status: 200, headers: { "content-type": "application/json" } }));
  await slow;
  const old = events[0];
  const response = events.find(x => x.phase === "response")!;
  expect(response.clientRequestId).toBe(old.clientRequestId);
  expect(response.pageViewId).toBe(old.pageViewId);
  expect(response.pageRoute).toBe("/product/a");
  expect(sent[0].get("x-browser-page-id")).toBe(old.pageViewId);
  expect(sent[1].get("x-browser-page-id")).not.toBe(old.pageViewId);
  expect(events.find(x => x.phase === "error")).toMatchObject({ pageRoute: "/cart", errorType: "TypeError" });
  expect(JSON.stringify(events)).not.toContain("secret network details");
});
