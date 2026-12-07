import { describe, expect, it } from "vitest";
import { products } from "../../commerce-platform/backend/catalog";
import { issueTask as issueCurrentTask, publicTask } from "../task-service";
import { verifyTask } from "../task-service";
import type { ResearchRecord } from "../../contracts/research";

// 两种历史比较证据分别冻结v3/v4规则；新五任务由独立契约套件验证。
function issueTask(input: Parameters<typeof issueCurrentTask>[0]) {
  const task = issueCurrentTask(input);
  delete task.maxDurationSeconds; delete task.foregroundRequired;
  task.taskVersion = "compare-v2";
 
  task.categoryId = "computing"; task.targetQuantity = 1;
  task.taskText = task.scenarioId === "compare" ? "比较电脑办公大类至少三件不同商品，每件停留至少五秒，不下单。" : `历史四任务夹具：${task.scenarioId}。`;

  return task;
}

describe("comparison browsing evidence", () => {
  it("accepts three distinct five-second visits without an answer and preserves old task semantics", () => {
    const task = { ...issueTask({ label: "human", sourceSubtype: "human.manual", scenarioId: "compare", batchId: "human-qa" }) };
    expect(task.taskVersion).toBe("compare-v2");
    expect(publicTask(task).answerRequired).toBe(false);
    const items = products.filter((product) => product.categoryId === "computing").slice(0, 3);
    const records: ResearchRecord[] = [];
    let index = 0;
    const add = (kind: string, data: Record<string, unknown>, ms: number) => records.push({
      id: String(++index), taskId: task.id, sessionId: "test-session", kind,
      occurredAt: new Date(1_700_000_000_000 + ms).toISOString(), data,
    });
    add("request", {}, 0);
    add("browser_snapshot", {}, 0);
    add("telemetry_batch", { acceptedCount: 1 }, 0);
    for (const [i, product] of items.entries()) {
      const route = `/product/${encodeURIComponent(product.slug)}`;
      const start = i * 10_000;
      add("product_view", { productId: product.id }, start);
      add("trajectory", { eventType: "page_view", route, clientTimestamp: new Date(1_700_000_000_000 + start).toISOString() }, start);
      add("trajectory", { eventType: "route_leave", route: "/", payloadJson: JSON.stringify({ route }),
        clientTimestamp: new Date(1_700_000_000_000 + start + 5_000).toISOString() }, start + 5_000);
    }
    expect(verifyTask(task, records).status).toBe("passed");
    expect(verifyTask(task, records).qualityPassed).toBe(true);
    const tooShort = records.map((row) => row.kind === "trajectory" && row.data.eventType === "route_leave"
      ? { ...row, data: { ...row.data, clientTimestamp: new Date(Date.parse(String(row.data.clientTimestamp)) - 100).toISOString() } }
      : row);
    expect(verifyTask(task, tooShort).status).toBe("incomplete");
    expect(verifyTask(task, [...records, { ...records[0], id: "order", kind: "order_created" }]).status).toBe("failed");
    expect(verifyTask(task, records.filter((row) => row.data.productId !== items[2].id && row.occurredAt < new Date(1_700_000_020_000).toISOString())).status).toBe("incomplete");
    const old = { ...task, taskVersion: "compare-v1" };
    expect(publicTask(old).answerRequired).toBe(true);
    expect(verifyTask(old, records).status).toBe("incomplete");
  });
});
