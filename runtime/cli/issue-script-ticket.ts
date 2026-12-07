import { randomBytes } from "node:crypto";
import { openCollectionDatabase } from "../research-db";
import { issueTask, isScenarioId, type RecoveryFault } from "../task-service";
import { secretDigest } from "../shared/security";
import { taskGoal } from "../../task-platform/backend/scenarios";
import { parseTaskGoalOptions } from "./task-options";

const args = process.argv.slice(2);
const flagAt = args.findIndex(value => value.startsWith("--"));
const positional = flagAt < 0 ? args : args.slice(0, flagAt);
const goalInput = parseTaskGoalOptions(flagAt < 0 ? [] : args.slice(flagAt));
const [batchId, scenarioId, runnerId, browserVersion, recoveryFault, sourceSubtype] = positional;
const resolvedSubtype = sourceSubtype === undefined || sourceSubtype === ""
  ? "script.playwright"
  : sourceSubtype;
const dataDir = process.env.TRACECART_DATA_DIR;
const origin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, "");
const cookieSecret = process.env.COOKIE_SECRET;
if (!batchId || !/^[A-Za-z0-9._-]{1,80}$/.test(batchId) || !isScenarioId(scenarioId) ||
    !runnerId || !/^[A-Za-z0-9._-]{1,80}$/.test(runnerId) ||
    !browserVersion || !/^[A-Za-z0-9._-]{1,80}$/.test(browserVersion) ||
    (recoveryFault && (!["recovery", "recovery_network", "recovery_stock"].includes(scenarioId) || !["network_error", "out_of_stock"].includes(recoveryFault))) ||
    !["script.playwright", "script.playwright_human"].includes(resolvedSubtype) ||
    !dataDir || !origin?.startsWith("https://") || !cookieSecret || cookieSecret.length < 32) {
  throw new Error("Usage: data:issue-script <batch-id> <scenario-id> <runner-version> <browser-version> [network_error|out_of_stock] [script.playwright|script.playwright_human]");
}
const research = openCollectionDatabase(dataDir);
try {
  const task = issueTask({ label: "script", sourceSubtype: resolvedSubtype,
    scenarioId, batchId, runnerId,
    recoveryFault: recoveryFault as RecoveryFault | undefined,
    actorMetadata: { scriptEngine: "playwright", browserVersion }, ...goalInput,
  });
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  research.collection.issue(task, secretDigest(token, cookieSecret), expiresAt);
  process.stdout.write(JSON.stringify({ taskId: task.id, url: `${origin}/c#${token}`,
    expiresAt, task: task.taskText, goal: taskGoal(task) }) + "\n");
} finally {
  research.collection.close();
}
