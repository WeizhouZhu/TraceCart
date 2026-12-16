import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";
import type { SQLInputValue } from "node:sqlite";
import { resolve } from "node:path";

import type { QueryStore, Row } from "../../contracts/query-store";
export type {QueryStore} from "../../contracts/query-store";
// One pinned connection per process. The existing repository's transaction
// callbacks are synchronous. A deadline prevents a stalled worker hanging the service.
export class MysqlConnection implements QueryStore {
  private readonly channel = new MessageChannel();
  private readonly signal = new Int32Array(new SharedArrayBuffer(4));
  private readonly worker = new Worker(resolve("runtime/storage/mysql-worker.mjs"), {
    workerData: { port: this.channel.port2, signal: this.signal },
    transferList: [this.channel.port2], execArgv: []
  });
  private closed = false;

  private query(sql: string, params: SQLInputValue[]) {
    if (this.closed) throw new Error("MySQL connection closed");
    Atomics.store(this.signal, 0, 0);
    this.channel.port1.postMessage({ sql, params });
    if (Atomics.wait(this.signal, 0, 0, 30000) === "timed-out") {
      this.close();
      throw new Error("MySQL worker timed out");
    }
    const message = receiveMessageOnPort(this.channel.port1)?.message;
    if (!message || message.error) throw new Error("MySQL: " + (message?.error ?? "no response"));
    return message.result;
  }

  prepare(sql: string) {
    return {
      all: (...args: SQLInputValue[]): Row[] => this.query(sql, args),
      get: (...args: SQLInputValue[]): Row | undefined => this.query(sql, args)[0],
      run: (...args: SQLInputValue[]): { changes: number } => this.query(sql, args)
    };
  }
  exec(sql: string) { this.query(sql, []); }
  close() {
    this.closed = true;
    this.channel.port1.close();
    void this.worker.terminate();
  }
}
