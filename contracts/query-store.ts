import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
export type Row = Record<string, SQLOutputValue>;
export interface QueryStore {
  prepare(sql: string): {
    get(...args: SQLInputValue[]): Row | undefined;
    all(...args: SQLInputValue[]): Row[];
    run(...args: SQLInputValue[]): { changes: number | bigint };
  };
  exec(sql: string): void;
  close(): void;
}

