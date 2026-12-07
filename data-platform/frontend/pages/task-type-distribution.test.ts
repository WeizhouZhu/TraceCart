import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe,expect,it} from "vitest";
import {TaskTypeDistribution} from "./task-type-distribution";
describe("task distribution by visitor class",()=>{
 it("uses per-task counts and merges every subtype into the three main classes",()=>{
  const html=renderToStaticMarkup(createElement(TaskTypeDistribution,{taskTypes:{compare:7,purchase:2},subtypeTasks:{"human.manual":{compare:2},"script.playwright":{compare:1},"ai.visual_gui":{compare:1,purchase:1},"ai.browser_semantic":{compare:1,purchase:1},"ai.workflow_hybrid":{compare:1},"ai.multi_agent":{compare:1}}}));
  for(const title of ['人类：2个会话（28.6%）','脚本：1个会话（14.3%）','Agent：4个会话（57.1%）','Agent：2个会话（100.0%）'])expect(html).toContain(title);
  expect(html).not.toContain('视觉 Agent');expect(html).toContain('data-source="ai" data-count="4"');
 });
 it("keeps all five empty tasks and avoids invented shares or division by zero",()=>{
  const html=renderToStaticMarkup(createElement(TaskTypeDistribution,{taskTypes:{},subtypeTasks:{}}));
  expect(html.match(/class="ops-task-track"/g)).toHaveLength(5);expect(html).not.toMatch(/NaN|Infinity|class="ops-task-segment/);
 });
});
