// Read-only aggregate inspection; no credentials or raw event payloads.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, readlinkSync } from 'node:fs';
import path from 'node:path';
const data = process.env.TRACECART_DATA_DIR ?? '/srv/tracecart/shared/data/collection';
const previousFile = path.join(data, 'research-test/data.sqlite');
const file = path.resolve(process.env.TRACECART_DB ?? process.env.TRACECART_TEST_DB ?? (existsSync(previousFile) ? previousFile : path.join(data, 'data.sqlite')));
const out = { observedAt: new Date().toISOString(), dataDir: data, databaseExists: existsSync(file) };
if (out.databaseExists) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    out.integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    out.counts = Object.fromEntries(['tasks', 'sessions', 'records', 'verdicts'].map(t => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
    out.sessionsByLabel = Object.fromEntries(db.prepare("SELECT json_extract(data_json,'$.label') AS label,COUNT(*) AS n FROM sessions GROUP BY label").all().map(r => [r.label, r.n]));
    out.recordsByKind = Object.fromEntries(db.prepare('SELECT kind, COUNT(*) AS n FROM records GROUP BY kind').all().map(r => [r.kind, r.n]));
  } finally { db.close(); }
}
if (process.platform !== 'win32') {
  out.release = readlinkSync('/srv/tracecart/current');
  out.services = Object.fromEntries(['tracecart', 'tracecart-control', 'nginx'].map(name => [name, execFileSync('systemctl',['is-active', name],{encoding:'utf8'}).trim()]));
}
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
