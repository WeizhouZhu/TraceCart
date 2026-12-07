import { randomBytes } from "node:crypto";
import { openCollectionDatabase } from "../research-db";
import { issueTask, isScenarioId } from "../task-service";
import { secretDigest } from "../shared/security";
import { taskGoal } from "../../task-platform/backend/scenarios";
import { parseTaskGoalOptions } from "./task-options";

const [batchId, scenarioId, ...remaining] = process.argv.slice(2);
// 兼容旧命令的参与者参数，但不再保存它；新命令可以直接跟目标参数。
const options = remaining[0] && !remaining[0].startsWith("--") ? remaining.slice(1) : remaining;
const goalInput = parseTaskGoalOptions(options);
const dataDir = process.env.TRACECART_DATA_DIR;
const origin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, "");
const cookieSecret = process.env.COOKIE_SECRET;
if (!batchId || !/^[A-Za-z0-9._-]{1,80}$/.test(batchId) || !isScenarioId(scenarioId) ||
    !dataDir ||
    !origin?.startsWith("https://") || !cookieSecret || cookieSecret.length < 32) {
  throw new Error("Usage: data:issue-human <batch-id> <compare|purchase|coupon|recovery> [goal options]; production environment required");
}

const research = openCollectionDatabase(dataDir);
try {
  const task = issueTask({ label: "human", sourceSubtype: "human.manual", scenarioId,
    batchId, subjectId: "human", runnerId: "human-protocol-v1", ...goalInput });
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  research.collection.issue(task, secretDigest(token, cookieSecret), expiresAt);
  process.stdout.write(JSON.stringify({ taskId: task.id, url: `${origin}/c#${token}`,
    expiresAt, task: task.taskText, goal: taskGoal(task) }) + "\n");
} finally {
  research.collection.close();
}
