import mysql from "mysql2/promise";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

if (!process.env.TRACECART_MYSQL_PASSWORD || !process.env.TRACECART_LEGACY_DB) {
  throw new Error("Set TRACECART_MYSQL_PASSWORD and TRACECART_LEGACY_DB");
}
const source = new DatabaseSync(resolve(process.env.TRACECART_LEGACY_DB), {readOnly:true});
const db = await mysql.createConnection({
  host: process.env.TRACECART_MYSQL_HOST || "10.1.0.5",
  port: Number(process.env.TRACECART_MYSQL_PORT || 3306),
  user: process.env.TRACECART_MYSQL_USER || "tracecart",
  database: process.env.TRACECART_MYSQL_DATABASE || "tracecart",
  password: process.env.TRACECART_MYSQL_PASSWORD
});
try {
  const ddl = await readFile(new URL("../runtime/storage/mysql.sql", import.meta.url), "utf8");
  for (const statement of ddl.split(";").map(s => s.trim()).filter(Boolean)) {
    await db.query(statement + " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin");
  }
  source.exec("PRAGMA query_only=ON; BEGIN");
  const {version, revision} = source.prepare("SELECT version,revision FROM collection_version WHERE singleton=1").get();
  const counters = source.prepare(`SELECT scenario_id,MAX(n) AS n FROM (
    SELECT scenario_id,last_sequence AS n FROM sample_counters
    UNION ALL SELECT scenario_id,task_sequence FROM tasks
  ) GROUP BY scenario_id`).all();
  await db.beginTransaction();
  await db.execute("INSERT INTO collection_version VALUES(1,?,?) ON DUPLICATE KEY UPDATE singleton=1", [version,revision]);
  for (const {scenario_id,n} of counters) {
    await db.execute("INSERT INTO sample_counters VALUES(?,?) ON DUPLICATE KEY UPDATE last_sequence=GREATEST(last_sequence,?)", [scenario_id,n,n]);
  }
  await db.commit();
  console.log({version,revision,counters,historyCopied:false});
} catch (error) {
  await db.rollback();
  throw error;
} finally {
  source.close();
  await db.end();
}
