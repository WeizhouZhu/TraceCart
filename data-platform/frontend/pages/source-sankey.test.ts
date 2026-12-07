import {createElement} from "react";
import {describe,expect,it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {SourceSankey} from "./source-sankey";
describe("three-level session sankey",()=>{
 it("preserves source totals and shows the actual subtype-task counts",()=>{
  const html=renderToStaticMarkup(createElement(SourceSankey,{labels:{human:6,script:2},subtypes:{"human.manual":6,"script.playwright":2},subtypeTasks:{"human.manual":{compare:2,purchase:3,coupon:1},"script.playwright":{compare:1,purchase:1}}}));
  for(const text of ["主体主类","执行子类型","任务类型","人类 → 人工访问：6 个会话","人工访问 → 任务1 · 比较商品：2 个会话","人工访问 → 任务2 · 普通购买：3 个会话","浏览器脚本 → 任务1 · 比较商品：1 个会话","任务1 · 比较商品：3 个会话","任务2 · 普通购买：4 个会话","任务4 · 网络失败恢复：0 个会话"])expect(html).toContain(text);
 });
 it("never fabricates a task allocation when the joint distribution is unavailable",()=>{
  const html=renderToStaticMarkup(createElement(SourceSankey,{labels:{human:6},subtypes:{"human.manual":6}}));
  expect(html).toContain("人工访问 → 未指定任务：6 个会话");expect(html).not.toContain("人工访问 → 任务1");expect(html).not.toMatch(/ y="-/);
 });
 it("renders an empty state without invalid coordinates",()=>{
  const html=renderToStaticMarkup(createElement(SourceSankey,{labels:{},subtypes:{},subtypeTasks:{}}));
  expect(html).toContain("暂无会话数据");expect(html).not.toMatch(/NaN|Infinity/);
 });
});
