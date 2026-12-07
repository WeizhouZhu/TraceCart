import { expect, test } from "vitest";
import { archivedPng, contextRows, publicOutput } from "./context-reader-model";

test("公开输入输出分角色呈现，不读取私有推理或把截图base64放进文字消息", () => {
  const rows = contextRows({ context: [
    { kind: "gateway_request", at: "2026-12-03T00:00:00Z", messages: [{ role: "system", content: "任务规则" }, { role: "user", content: "购买商品", image: { path: "images/a.png" } }] },
    { kind: "gateway_response", at: "2026-12-03T00:00:01Z", content: '{"action":"click","reason":"查看商品"}', reasoning_content: "private-thought" },
    { kind: "observation", title: "商品详情", url: "https://store.test/product/a", visibleText: "价格", image: { path: "images/a.png" } },
  ], artifacts: [{ base64: "huge-image" }] });
  expect(rows.map(row => row.role)).toEqual(expect.arrayContaining(["系统提示", "任务与观察输入", "模型公开输出", "页面观察"]));
  expect(JSON.stringify(rows)).not.toMatch(/private-thought|huge-image/);
  expect(publicOutput(rows.find(row => row.role === "模型公开输出")!.text)).toEqual([{ label: "动作", text: "click" }, { label: "依据", text: "查看商品" }]);
});

test("截图仅允许归档内PNG，远程URL和伪装的HTML不会变成图片", () => {
  const archive = { artifacts: [{ path: "valid", mimeType: "image/png", base64: "iVBORw0KGgo=" }, { path: "html", mimeType: "image/png", base64: "PHNjcmlwdD4=" }, { path: "remote", mimeType: "image/png", base64: "https://example.test/a.png" }] };
  expect(archivedPng(archive, "valid")).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(archivedPng(archive, "html")).toBeUndefined();
  expect(archivedPng(archive, "remote")).toBeUndefined();
  expect(archivedPng(archive, "missing")).toBeUndefined();
});
