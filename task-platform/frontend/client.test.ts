import { afterEach, expect, test, vi } from "vitest";
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
test("业务页面不注入采集头或额外上传请求", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({text:"购物",answerRequired:false})));
  vi.stubGlobal("fetch",fetch); const client = await import("./client");
  expect(await client.hasHumanTask()).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].headers).not.toHaveProperty("X-Request-Id");
});
test("领取沿用普通请求，失效任务返回无任务", async () => {
  const fetch=vi.fn().mockImplementation(async () => new Response(JSON.stringify({message:"无任务"}),{status:403}));
  vi.stubGlobal("fetch",fetch);const client=await import("./client");
  expect(await client.hasHumanTask()).toBe(false);
  await expect(client.claimTask("fixture")).rejects.toThrow("无任务");
});
