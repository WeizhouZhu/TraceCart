import { openCollectionDatabase } from "../research-db";

const taskId = process.argv[2];
const dataDir = process.env.TRACECART_DATA_DIR;
if (!taskId || !/^[a-f0-9-]{36}$/i.test(taskId) || !dataDir) {
  throw new Error("Usage: data:revoke-ticket <task-uuid>; TRACECART_DATA_DIR required");
}
const research = openCollectionDatabase(dataDir);
try {
  const now = new Date().toISOString();
  const changed = research.collection.db.prepare(
    "UPDATE tickets SET expires_at=? WHERE task_id=? AND used_at IS NULL AND expires_at>?"
  ).run(now, taskId, now).changes;
  process.stdout.write(JSON.stringify({ taskId, revokedUnusedTickets: changed }) + "\n");
} finally {
  research.collection.close();
}
