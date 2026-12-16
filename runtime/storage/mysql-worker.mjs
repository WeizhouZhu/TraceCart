import { workerData } from "node:worker_threads";
import mysql from "mysql2/promise";

const { port, signal } = workerData;
let connection;
let transaction = false;

async function execute({ sql, params }) {
  if (!connection) {
    if (transaction) throw new Error("Transaction connection lost");
    if (!process.env.TRACECART_MYSQL_PASSWORD) throw new Error("Missing TRACECART_MYSQL_PASSWORD");
    connection = await mysql.createConnection({
      host: process.env.TRACECART_MYSQL_HOST || "10.1.0.5",
      port: Number(process.env.TRACECART_MYSQL_PORT || 3306),
      user: process.env.TRACECART_MYSQL_USER || "tracecart",
      password: process.env.TRACECART_MYSQL_PASSWORD,
      database: process.env.TRACECART_MYSQL_DATABASE || "tracecart",
      charset: "UTF8MB4_BIN", connectTimeout: 5000, enableKeepAlive: true
    });
    connection.on("error", () => { connection = undefined; });
    await connection.query("SET SESSION innodb_lock_wait_timeout=8");
  }
  const args = params.map(value => value instanceof Uint8Array ? Buffer.from(value) : value);
  const [result] = args.length ? await connection.execute({sql, timeout: 20000}, args) : await connection.query({sql, timeout:20000});
  if (sql === "START TRANSACTION") transaction = true;
  if (sql === "COMMIT" || sql === "ROLLBACK") transaction = false;
  return Array.isArray(result) ? result : { changes: result.affectedRows };
}

port.on("message", async message => {
  try {
    port.postMessage({ result: await execute(message) });
  } catch (error) {
    if (message.sql === "ROLLBACK") {
      connection?.destroy();
      connection = undefined;
      transaction = false;
    }
    port.postMessage({ error: error.code || "Database operation failed" });
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
