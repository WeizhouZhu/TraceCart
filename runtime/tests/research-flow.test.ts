import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ResearchDatabase, openCollectionDatabase } from "../research-db";
import { issueTask as issueCurrentTask } from "../task-service";
import { verifyTask } from "../task-service";

// 本组保留旧四任务校验契约；不以缺少生命周期的新任务冒充历史样本。
function issueTask(input: Parameters<typeof issueCurrentTask>[0]) {
  const task = issueCurrentTask(input);
  delete task.maxDurationSeconds; delete task.foregroundRequired;
  task.scenarioId = input.scenarioId;
  task.taskVersion = input.scenarioId === "compare" ? "compare-v2" : `${input.scenarioId}-v1`;
 
  task.targetQuantity = 1;
  if (task.scenarioId === "compare") task.categoryId = "computing";
  task.taskText = task.scenarioId === "compare" ? "比较电脑办公大类至少三件不同商品，每件停留至少五秒，不下单。" : `历史四任务夹具：${task.scenarioId}。`;

  return task;
}

const directories: string[] = [];
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "tracecart-research-"));
  directories.push(directory);
  const collection = new ResearchDatabase(path.join(directory, "data.sqlite"));
  return { collection };
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("research collection gates", () => {
  it("claims an opaque ticket once in the collection database", () => {
    const { collection } = fixture();
    const task = issueTask({ label: "human", sourceSubtype: "human.manual", scenarioId: "compare", batchId: "batch-a", subjectId: "p-1" });
    collection.issue(task, "opaque-digest", new Date(Date.now() + 60_000).toISOString());
    expect(collection.claim("opaque-digest", { sessionId: "session-1", startedAt: new Date().toISOString() })?.id).toBe(task.id);
    expect(collection.claim("opaque-digest", { sessionId: "session-2", startedAt: new Date().toISOString() })).toBeNull();
    collection.close();
  });

  it("rolls back tasks, tickets and sample numbers when batch issuance fails", () => {
    const { collection } = fixture();
    const input = { label: "human", sourceSubtype: "human.manual", scenarioId: "compare", batchId: "bulk" } as const;
    const first = issueTask(input);
    const second = issueTask(input);
    const expiresAt = "2099-01-01";
    try {
      expect(() => collection.issueBatch([
        { task: first, tokenDigest: "duplicate" },
        { task: second, tokenDigest: "duplicate" },
      ], expiresAt)).toThrow(/UNIQUE constraint failed: tickets.token_digest/);
      expect(collection.listTasks("bulk")).toEqual([]);
      expect(collection.taskForTicketDigest("duplicate")).toBeNull();
      collection.issue(first, "retry", expiresAt);
      expect(collection.db.prepare("SELECT task_sequence FROM tasks WHERE id=?").get(first.id)?.task_sequence).toBe(1);
    } finally { collection.close(); }
  });

  it("rejects a smaller paid coupon even when another order later uses the largest coupon", () => {
    const task = issueTask({ label: "script", sourceSubtype: "script.http_client", scenarioId: "coupon", batchId: "batch-b" });
    const [small, largest] = [...task.coupons].sort((a, b) => a.amount - b.amount).filter((_, index) => index === 0 || index === 2);
    const rows = [
      { kind: "request", data: { path: "/api/orders" } },
      { kind: "order_created", data: { orderId: "one", items: [{ productId: task.targetProductId, quantity: 1 }], couponId: small.id, discount: small.amount } },
      { kind: "payment_succeeded", data: { orderId: "one" } },
      { kind: "order_created", data: { orderId: "two", items: [{ productId: task.targetProductId, quantity: 1 }], couponId: largest.id, discount: largest.amount } },
      { kind: "payment_succeeded", data: { orderId: "two" } },
    ].map((row, index) => ({ id: String(index), taskId: task.id, sessionId: "s", occurredAt: "2026-01-01", ...row }));
    expect(verifyTask(task, rows).status).toBe("failed");
  });

  it("keeps existing tasks and frozen purposes when opening the old database path", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-existing-"));
    directories.push(directory);
    const file = path.join(directory,"research-test","data.sqlite");
    const old = new ResearchDatabase(file);
    const task = {...issueTask({label:"script",sourceSubtype:"script.http_client",scenarioId:"purchase",batchId:"existing"})};
    old.issue(task,"old-digest",new Date(Date.now()+60000).toISOString()); old.close();
    const current = openCollectionDatabase(directory);
    expect(current.collection.file).toBe(file);
    expect(current.collection.getTask(task.id)).toEqual(task);
    current.collection.close();
  });

  it("reopens the same collection database without a purpose or promotion gate", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-single-"));
    directories.push(directory);
    const task = issueTask({label:"script",sourceSubtype:"script.http_client",scenarioId:"purchase",batchId:"single"});
    expect(task).not.toHaveProperty("purpose");
    const first = openCollectionDatabase(directory);
    first.collection.issue(task,"single-digest",new Date(Date.now()+60000).toISOString());
    first.collection.close();
    const second = openCollectionDatabase(directory);
    expect(second.collection.getTask(task.id)).toEqual(task);
    expect(second.collection.db.prepare("SELECT name FROM sqlite_master WHERE name='promotions'").get()).toBeUndefined();
    second.collection.close();
  });
});
