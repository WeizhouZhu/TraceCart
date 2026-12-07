import { openCollectionDatabase } from "../research-db";
import { verifyTask } from "../task-service";

const taskId = process.argv[2];
const dataDir = process.env.TRACECART_DATA_DIR;
if (!taskId || !/^[a-f0-9-]{36}$/i.test(taskId) || !dataDir) {
  throw new Error("Usage: data:verify <task-uuid>; TRACECART_DATA_DIR required");
}
const research = openCollectionDatabase(dataDir);
try {
  const task = research.collection.getTask(taskId);
  if (!task) throw new Error("Task not found in the test database");
  const {records,verdict} = research.collection.transaction(() => {
    const records=research.collection.records(task.id);const verdict=verifyTask(task,records);research.collection.saveVerdict(verdict);return {records,verdict};
  });
  const evidenceCounts: Record<string, number> = {};
  for (const record of records) evidenceCounts[record.kind] = (evidenceCounts[record.kind] ?? 0) + 1;
  process.stdout.write(JSON.stringify({ taskId: task.id, status: verdict.status,
    qualityPassed: verdict.qualityPassed, checks: verdict.checks,
    qualityChecks: verdict.qualityChecks, evidenceCounts, reasons: verdict.reasons }) + "\n");
} finally {
  research.collection.close();
}
