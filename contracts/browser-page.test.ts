import { afterEach, expect, test, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

function browser() {
  const attributes = new Map<string, string>();
  const location = { pathname: "/product/one", search: "" };
  const events: Array<{ type: string; detail: string }> = [];
  vi.stubGlobal("document", { documentElement: {
    getAttribute: (key: string) => attributes.get(key) ?? null,
    setAttribute: (key: string, value: string) => attributes.set(key, value),
  }, querySelector: () => null });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string, public options: { detail: string }) {} get detail() { return this.options.detail; } });
  vi.stubGlobal("window", { location, dispatchEvent: (e: { type: string; detail: string }) => { events.push(e); return true; } });
  return { location, events, attributes };
}

test("two JS worlds share document/page identity and a route change creates only one page", async () => {
  const { location } = browser();
  const pageWorld = await import("./browser-page");
  const first = pageWorld.browserPageContext();
  vi.resetModules();
  const isolatedWorld = await import("./browser-page");
  expect(isolatedWorld.browserPageContext()).toEqual(first);
  location.pathname = "/cart";
  const next = pageWorld.browserPageContext();
  expect(next).toMatchObject({ documentId: first.documentId, previousPageViewId: first.pageViewId, pageSequence: 2 });
  expect(next.pageViewId).not.toBe(first.pageViewId);
  expect(isolatedWorld.browserPageContext()).toEqual(next);
  expect(pageWorld.browserPageContext()).toEqual(next);
});

test("request contexts freeze page identity, unique IDs and same-page start ordering", async () => {
  const { location } = browser();
  const ctx = await import("./browser-page");
  const a = ctx.startBrowserRequest(), b = ctx.startBrowserRequest();
  expect(b.previousClientRequestId).toBe(a.clientRequestId);
  expect(b.clientRequestSequence).toBe(a.clientRequestSequence + 1);
  location.pathname = "/checkout";
  const c = ctx.startBrowserRequest();
  expect(c.previousClientRequestId).toBeUndefined();
  expect(c.previousPageViewId).toBe(a.pageViewId);
  expect(a.pageRoute).toBe("/product/one");
  expect(c.pageViewId).not.toBe(a.pageViewId);
  const headers = ctx.browserRequestHeaders(a, new Headers({ "X-Request-Id": "caller-value", "Accept": "application/json" }));
  expect(headers.get("x-request-id")).toBe(a.clientRequestId);
  expect(headers.get("accept")).toBe("application/json");
  expect(headers.get("x-browser-page-id")).toBe(a.pageViewId);
});

test("rapid history transitions without requests are recorded synchronously", async () => {
  const { location, events } = browser();
  window.history = { pushState: (_state: unknown, _unused: string, url?: string | URL | null) => {
    location.pathname = String(url);
  }, replaceState: () => {} } as unknown as History;
  window.addEventListener = () => {};
  const ctx = await import("./browser-page");
  ctx.installBrowserPageTracking();
  window.history.pushState({}, "", "/cart");
  window.history.pushState({}, "", "/checkout");
  const pages = events.filter(e => e.type === ctx.BROWSER_CONTEXT_EVENT).map(e => JSON.parse(e.detail));
  expect(pages.map(p => p.pageRoute)).toEqual(["/product/one", "/cart", "/checkout"]);
  expect(pages[2].previousPageViewId).toBe(pages[1].pageViewId);
  expect(pages[2].pageSequence).toBe(3);
});
