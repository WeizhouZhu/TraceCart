import { MysqlConnection, type QueryStore } from "./storage/mysql";
import { detailKinds, storeDetails, readDetails } from "./storage/pages";
import { requestWindows, requestInWindow } from "../contracts/collection-state";
import { DATA_VERSION } from "../contracts/data-version";
import { activeCompletion } from "../contracts/collection-state";
import type { TaskVerdict, ResearchRecord } from "../contracts/research";
export type { TaskVerdict, ResearchRecord, VerdictStatus } from "../contracts/research";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TaskInstance } from "../contracts/task";
import { numericTaskRevision } from "../contracts/task-revision";

interface TicketRow {
  id: string;
  task_id: string;
  expires_at: string;
  used_at: string | null;
}

export class ResearchDatabase {
  readonly db: QueryStore;
  private pending: ResearchRecord[] = [];
  private writing = false;
  private locked = new Map<string, {task:string, active:boolean}>();

  constructor(readonly file: string, readonly mysql = false) {
    if (mysql) {
      this.db = new MysqlConnection();
      this.collectionVersion();
      return;
    }
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, label TEXT NOT NULL,
        source_subtype TEXT NOT NULL, scenario_id TEXT NOT NULL,
        issued_at TEXT NOT NULL, data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
        token_digest TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
        used_at TEXT, session_id TEXT
      );
      CREATE TABLE IF NOT EXISTS collection_version (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        version INTEGER NOT NULL CHECK(version>=1),
        revision INTEGER NOT NULL CHECK(revision>=0)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
        started_at TEXT NOT NULL, data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
        session_id TEXT NOT NULL REFERENCES sessions(id), kind TEXT NOT NULL,
        occurred_at TEXT NOT NULL, data_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS records_task_kind ON records(task_id, kind, occurred_at);
      CREATE TABLE IF NOT EXISTS verdicts (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), status TEXT NOT NULL,
        verified_at TEXT NOT NULL, data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sample_counters (
        scenario_id TEXT PRIMARY KEY,last_sequence INTEGER NOT NULL CHECK(last_sequence>=0)
      );
      CREATE TABLE IF NOT EXISTS business_state (
        kind TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL,
        data_json TEXT NOT NULL,
        PRIMARY KEY(kind,id)
      );
    `);
    // 持锁后检查字段，两个运行进程同时启动也只迁移一次；冻结JSON和哈希不改写。
    this.db.exec(this.mysql ? "START TRANSACTION" : "BEGIN IMMEDIATE");
    try {
      const columns = this.db.prepare("PRAGMA table_info(tasks)").all().map(row => row.name);
      if (!columns.includes("task_version")) this.db.exec("ALTER TABLE tasks ADD COLUMN task_version INTEGER");
      if (!columns.includes("task_sequence")) this.db.exec("ALTER TABLE tasks ADD COLUMN task_sequence INTEGER");
      const sequence = new Map<string, number>();
      for (const row of this.db.prepare("SELECT scenario_id,MAX(task_sequence) AS n FROM tasks GROUP BY scenario_id").all()) {
        sequence.set(String(row.scenario_id), Number(row.n ?? 0));
      }
      const update = this.db.prepare("UPDATE tasks SET task_version=?,task_sequence=? WHERE id=?");
      for (const row of this.db.prepare("SELECT id,scenario_id,data_json,task_version,task_sequence FROM tasks WHERE task_version IS NULL OR task_sequence IS NULL ORDER BY issued_at,id").all()) {
        const scenario = String(row.scenario_id);
        const serial = row.task_sequence == null ? (sequence.get(scenario) ?? 0) + 1 : Number(row.task_sequence);
        sequence.set(scenario, Math.max(serial, sequence.get(scenario) ?? 0));
        update.run(row.task_version ?? numericTaskRevision(JSON.parse(String(row.data_json)).taskVersion), serial, row.id);
      }
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tasks_scenario_sequence ON tasks(scenario_id,task_sequence)");
      if (!columns.includes("sample_id")) this.db.exec("ALTER TABLE tasks ADD COLUMN sample_id TEXT");
      // 样本编号不是展示时拼接的临时标签，而是永久唯一的业务索引。
      this.db.exec(`UPDATE tasks SET sample_id=(CASE scenario_id
        WHEN 'compare' THEN '01' WHEN 'purchase' THEN '02' WHEN 'coupon' THEN '03'
        WHEN 'recovery_network' THEN '04' WHEN 'recovery_stock' THEN '05' ELSE '历史' END)
        || '-' || printf('%04d',task_sequence) WHERE sample_id IS NULL`);
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tasks_sample_id ON tasks(sample_id)");
      // 清理样本不重置编号；计数器和签发同事务更新。
      this.db.exec(`INSERT INTO sample_counters(scenario_id,last_sequence)
        SELECT scenario_id,MAX(task_sequence) FROM tasks GROUP BY scenario_id
        ON CONFLICT(scenario_id) DO UPDATE SET last_sequence=MAX(last_sequence,excluded.last_sequence)`);
      this.db.prepare("INSERT OR IGNORE INTO collection_version VALUES(1,?,0)").run(DATA_VERSION);
      const sessionColumns = this.db.prepare("PRAGMA table_info(sessions)").all().map(row => row.name);
      if (!sessionColumns.includes("data_version")) this.db.exec("ALTER TABLE sessions ADD COLUMN data_version INTEGER NOT NULL DEFAULT 1 CHECK(data_version>=1)");
      if (!sessionColumns.includes("collection_revision")) this.db.exec("ALTER TABLE sessions ADD COLUMN collection_revision INTEGER NOT NULL DEFAULT 0");
      if (!sessionColumns.includes("sample_id")) this.db.exec("ALTER TABLE sessions ADD COLUMN sample_id TEXT");
      // 极少数旧任务有多会话时保留全部关系，首会话用任务编号，其余显式加会话后缀。
      for (const row of this.db.prepare("SELECT s.id,s.task_id,t.sample_id FROM sessions s JOIN tasks t ON t.id=s.task_id WHERE s.sample_id IS NULL ORDER BY s.task_id,s.started_at,s.id").all()) {
        const ordinal = Number(this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE task_id=? AND sample_id IS NOT NULL").get(row.task_id)!.n) + 1;
        const value = String(row.sample_id) + (ordinal === 1 ? "" : `-S${String(ordinal).padStart(2, "0")}`);
        this.db.prepare("UPDATE sessions SET sample_id=? WHERE id=?").run(value, row.id);
      }
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS sessions_sample_id ON sessions(sample_id)");
      // 有效位由服务端校验维护，迁移默认不承认旧缓存判定，需重新校验。
      for (const table of ["tasks", "sessions"]) {
        const fields = this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
        if (!fields.includes("is_delete")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN is_delete INTEGER NOT NULL DEFAULT 0 CHECK(is_delete IN (0,1))`);
        if (!fields.includes("is_valid")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN is_valid INTEGER NOT NULL DEFAULT 0 CHECK(is_valid IN (0,1))`);
        if (!fields.includes("validated_at")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN validated_at TEXT`);
        if (!fields.includes("validity_reason")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN validity_reason TEXT NOT NULL DEFAULT 'unverified'`);
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS sessions_valid ON sessions(is_valid,task_id);
        CREATE INDEX IF NOT EXISTS tasks_valid ON tasks(is_valid,issued_at);
        DROP TRIGGER IF EXISTS evidence_invalidates_sample;
        CREATE TRIGGER evidence_invalidates_sample AFTER INSERT ON records
        WHEN NEW.kind NOT IN ('agent_context_review','agent_context_manual_review','human_capture_consent','post_collection_request','collection_resume_review')
        BEGIN
          UPDATE tasks SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE id=NEW.task_id;
          UPDATE sessions SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE task_id=NEW.task_id;
        END;
        CREATE TRIGGER IF NOT EXISTS new_session_invalidates_task AFTER INSERT ON sessions BEGIN
          UPDATE tasks SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE id=NEW.task_id;
          UPDATE sessions SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE task_id=NEW.task_id;
        END;`);
      const taskFields = this.db.prepare("PRAGMA table_info(tasks)").all().map(row => row.name);
      if (!taskFields.includes("manual_invalidated")) this.db.exec("ALTER TABLE tasks ADD COLUMN manual_invalidated INTEGER NOT NULL DEFAULT 0 CHECK(manual_invalidated IN (0,1))");
      if (!taskFields.includes("invalidated_at")) this.db.exec("ALTER TABLE tasks ADD COLUMN invalidated_at TEXT");
      if (!taskFields.includes("invalidation_reason")) this.db.exec("ALTER TABLE tasks ADD COLUMN invalidation_reason TEXT");
      if (!taskFields.includes("deleted_at")) this.db.exec("ALTER TABLE tasks ADD COLUMN deleted_at TEXT");
      if (!taskFields.includes("deletion_reason")) this.db.exec("ALTER TABLE tasks ADD COLUMN deletion_reason TEXT");
      this.db.exec(`CREATE INDEX IF NOT EXISTS tasks_not_deleted ON tasks(is_delete,issued_at);
        CREATE INDEX IF NOT EXISTS review_tasks_order ON tasks(issued_at DESC,id DESC) WHERE is_delete=0;
        CREATE INDEX IF NOT EXISTS review_valid_tasks_order ON tasks(issued_at DESC,id DESC) WHERE is_delete=0 AND is_valid=1;
        CREATE INDEX IF NOT EXISTS sessions_task ON sessions(task_id,started_at,id);
        CREATE INDEX IF NOT EXISTS tickets_task ON tickets(task_id,expires_at DESC,id DESC,used_at);
        CREATE INDEX IF NOT EXISTS records_task_session_kind ON records(task_id,session_id,kind,occurred_at);
        UPDATE sessions SET is_delete=1,is_valid=0,validity_reason='deleted' WHERE task_id IN (SELECT id FROM tasks WHERE is_delete=1);
        UPDATE tasks SET is_valid=0,validity_reason='deleted' WHERE is_delete=1;`);
      // 审阅与旧有效位迁移复用生命周期证据，保留旧版普通导航的兼容口径。
      this.db.exec(`CREATE VIEW IF NOT EXISTS completed_sessions AS
        SELECT s.* FROM sessions s JOIN tasks t ON t.id=s.task_id
        WHERE s.is_delete=0 AND t.is_delete=0
        AND EXISTS(SELECT 1 FROM records b WHERE b.task_id=s.task_id AND b.session_id=s.id AND b.kind='collection_started')
        AND EXISTS(
          SELECT 1 FROM records e WHERE e.task_id=s.task_id AND e.session_id=s.id AND e.kind='collection_completed'
          AND NOT EXISTS(SELECT 1 FROM records r WHERE r.task_id=s.task_id AND r.session_id=s.id AND r.kind='collection_resumed'
            AND json_extract(r.data_json,'$.previousCompletionId')=COALESCE(json_extract(e.data_json,'$.completionId'),e.id)
            AND (json_extract(r.data_json,'$.documentId') IS NOT 'navigation' OR EXISTS(
              SELECT 1 FROM records a WHERE a.task_id=s.task_id AND a.session_id=s.id AND a.kind='trajectory' AND a.occurred_at>=e.occurred_at
                AND COALESCE(json_extract(a.data_json,'$.documentId'),'')!=''
                AND NOT EXISTS(SELECT 1 FROM json_each(e.data_json,'$.documents') d WHERE json_extract(d.value,'$.documentId')=json_extract(a.data_json,'$.documentId'))))));
        UPDATE tasks SET is_valid=0,validated_at=NULL,validity_reason='lifecycle_incomplete'
          WHERE is_valid=1 AND NOT EXISTS(SELECT 1 FROM completed_sessions s WHERE s.task_id=tasks.id);
        UPDATE sessions SET is_valid=0,validated_at=NULL,validity_reason=(SELECT validity_reason FROM tasks WHERE tasks.id=sessions.task_id)
          WHERE is_valid=1 AND EXISTS(SELECT 1 FROM tasks WHERE tasks.id=sessions.task_id AND tasks.is_valid=0);`);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  collectionVersion() {
    return this.db.prepare("SELECT version,revision FROM collection_version WHERE singleton=1").get() as {
      version: number; revision: number;
    };
  }

  // 每次启用都换代，回退数字时也不会重新接收旧会话的待传数据。
  switchCollectionVersion(revision: number, step: 1 | -1) {
    if (this.mysql) return this.transaction(() => {
      const changed = this.db.prepare("UPDATE collection_version SET version=version+?,revision=revision+1 WHERE singleton=1 AND revision=? AND version+? BETWEEN 1 AND 2147483647").run(step,revision,step);
      return changed.changes ? this.collectionVersion() : undefined;
    });
    return this.db.prepare(`UPDATE collection_version SET version=version+?,revision=revision+1
      WHERE singleton=1 AND revision=? AND version+? BETWEEN 1 AND 2147483647 RETURNING version,revision`)
      .get(step, revision, step) as { version: number; revision: number } | undefined;
  }

  activeCollectionRevision(sessionId: string) {
    const active = this.db.prepare(`SELECT v.revision FROM sessions s JOIN collection_version v
      ON s.collection_revision=v.revision AND s.data_version=v.version WHERE s.id=? AND s.is_delete=0`).get(sessionId);
    return active ? Number(active.revision) : null;
  }

  issue(task: TaskInstance, tokenDigest: string, expiresAt: string) {
    return this.issueBatch([{ task, tokenDigest }], expiresAt)[0];
  }

  issueBatch(entries: readonly { task: TaskInstance; tokenDigest: string }[], expiresAt: string) {
    return this.transaction(() => entries.map(({ task, tokenDigest }) => {
      const ticketId = randomUUID();
      if (this.mysql) this.db.prepare("INSERT INTO sample_counters VALUES(?,1) ON DUPLICATE KEY UPDATE last_sequence=last_sequence+1").run(task.scenarioId);
      const serial = this.mysql ? Number(this.db.prepare("SELECT last_sequence FROM sample_counters WHERE scenario_id=?").get(task.scenarioId)!.last_sequence) : Number(this.db.prepare(`INSERT INTO sample_counters(scenario_id,last_sequence) VALUES(?,1)
        ON CONFLICT(scenario_id) DO UPDATE SET last_sequence=last_sequence+1 RETURNING last_sequence`).get(task.scenarioId)!.last_sequence);
      const prefix: Record<string, string> = { compare: "01", purchase: "02", coupon: "03", recovery_network: "04", recovery_stock: "05" };
      const sampleId = `${prefix[task.scenarioId] ?? "历史"}-${String(serial).padStart(4, "0")}`;
      this.db.prepare("INSERT INTO tasks(id,batch_id,label,source_subtype,scenario_id,issued_at,data_json,task_version,task_sequence,sample_id) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(task.id, task.batchId, task.label, task.sourceSubtype, task.scenarioId, task.issuedAt, JSON.stringify(task), numericTaskRevision(task.taskVersion), serial, sampleId);
      this.db.prepare("INSERT INTO tickets(id,task_id,token_digest,expires_at) VALUES(?,?,?,?)")
        .run(ticketId, task.id, tokenDigest, expiresAt);
      return ticketId;
    }));
  }

  taskForTicketDigest(tokenDigest: string) {
    const row = this.db.prepare("SELECT t.data_json FROM tasks t JOIN tickets k ON k.task_id=t.id WHERE k.token_digest=? AND t.is_delete=0")
      .get(tokenDigest) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as TaskInstance : null;
  }

  claim<T extends { sessionId: string; startedAt: string }>(tokenDigest: string, session: T, current = new Date().toISOString()) {
    this.db.exec(this.mysql ? "START TRANSACTION" : "BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT k.id,k.task_id,k.expires_at,k.used_at FROM tickets k JOIN tasks t ON t.id=k.task_id WHERE k.token_digest=? AND t.is_delete=0" + (this.mysql ? " FOR UPDATE" : ""))
        .get(tokenDigest) as unknown as TicketRow | undefined;
      if (!row || row.used_at || row.expires_at <= current) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db.prepare("UPDATE tickets SET used_at=?,session_id=? WHERE id=?")
        .run(current, session.sessionId, row.id);
      const { version, revision } = this.collectionVersion();
      this.db.prepare("INSERT INTO sessions(id,task_id,started_at,data_json,sample_id,data_version,collection_revision) VALUES(?,?,?,?,?,?,?)")
        .run(session.sessionId, row.task_id, session.startedAt, JSON.stringify({ ...session, dataVersion: version }), this.nextSessionSampleId(row.task_id), version, revision);
      this.db.exec("COMMIT");
      Object.assign(session, { dataVersion: version });
      return this.getTask(row.task_id);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getTask(id: string) {
    const row = this.db.prepare("SELECT data_json FROM tasks WHERE id=? AND is_delete=0").get(id) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as TaskInstance : null;
  }

  listTasks(batchId?: string) {
    const rows = batchId
      ? this.db.prepare("SELECT data_json FROM tasks WHERE is_delete=0 AND batch_id=? ORDER BY issued_at").all(batchId)
      : this.db.prepare("SELECT data_json FROM tasks WHERE is_delete=0 ORDER BY issued_at").all();
    return (rows as unknown as Array<{ data_json: string }>).map((row) => JSON.parse(row.data_json) as TaskInstance);
  }

  getTaskForSession(sessionId: string) {
    const row = this.db.prepare("SELECT t.data_json FROM tasks t JOIN sessions s ON s.task_id=t.id WHERE s.id=? AND s.is_delete=0 AND t.is_delete=0")
      .get(sessionId) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as TaskInstance : null;
  }

  getSession<T>(id: string): T | null {
    const row = this.db.prepare("SELECT data_json FROM sessions WHERE is_delete=0 AND id=?").get(id) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as T : null;
  }

  allSessions<T>(): T[] {
    return (this.db.prepare("SELECT data_json FROM sessions WHERE is_delete=0").all() as unknown as Array<{ data_json: string }>)
      .map((row) => JSON.parse(row.data_json) as T);
  }

  upsertSession(session: { sessionId: string; collectionTaskId: string | null; startedAt: string }) {
    if (!session.collectionTaskId) throw new Error("Research session has no task");
    if (!this.getTask(session.collectionTaskId)) return; // 已删除任务不接受迟到会话写入。
    const existing = this.db.prepare("SELECT sample_id,task_id FROM sessions WHERE id=?").get(session.sessionId);
    if (existing && existing.task_id !== session.collectionTaskId) throw new Error("Session sample cannot be rebound to another task");
    if (this.mysql) {
      if (!existing) throw new Error("Unclaimed session");
      this.db.prepare("UPDATE sessions SET data_json=json_set(?,'$.dataVersion',data_version),change_seq=change_seq+1 WHERE id=? AND is_delete=0").run(JSON.stringify(session),session.sessionId);
      return;
    }
    this.db.prepare(`INSERT INTO sessions(id,task_id,started_at,data_json,sample_id,data_version,collection_revision)
      SELECT ?,?,?,json_set(?,'$.dataVersion',version),?,version,revision FROM collection_version
      WHERE singleton=1 AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND is_delete=0)
      ON CONFLICT(id) DO UPDATE SET data_json=json_set(excluded.data_json,'$.dataVersion',sessions.data_version)`)
      .run(session.sessionId, session.collectionTaskId, session.startedAt, JSON.stringify(session), existing?.sample_id ?? this.nextSessionSampleId(session.collectionTaskId), session.collectionTaskId);
  }

  private nextSessionSampleId(taskId: string) {
    const task = this.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(taskId);
    if (!task?.sample_id) throw new Error("Task has no persistent sample ID");
    let ordinal = Number(this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE task_id=?").get(taskId)!.n) + 1;
    let sample = String(task.sample_id) + (ordinal === 1 ? "" : `-S${String(ordinal).padStart(2, "0")}`);
    while (this.db.prepare("SELECT 1 FROM sessions WHERE sample_id=?").get(sample)) {
      ordinal++; sample = `${task.sample_id}-S${String(ordinal).padStart(2, "0")}`;
    }
    return sample;
  }

  record(taskId: string, sessionId: string, kind: string, data: Record<string, unknown>, occurredAt = new Date().toISOString(), activeOnly = false): string|null {
    if (this.mysql && !this.writing) return this.transaction<string|null>(() => this.record(taskId,sessionId,kind,data,occurredAt,activeOnly));
    const id = randomUUID();
    if (this.mysql) {
      if (!this.locked.has(sessionId)) {
        const row = this.db.prepare(`SELECT s.task_id, (s.collection_revision=v.revision AND s.data_version=v.version) AS enabled
          FROM sessions s JOIN collection_version v ON v.singleton=1 WHERE s.id=? AND s.is_delete=0 FOR UPDATE`).get(sessionId);
        if (!row) return null;
        this.locked.set(sessionId,{task:String(row.task_id),active:!!row.enabled});
      }
      const lock = this.locked.get(sessionId)!;
      if (lock.task !== taskId || (activeOnly && !lock.active)) return null;
      this.pending.push({id,taskId,sessionId,kind,data,occurredAt});
      return id;
    }
    // 判定与插入同一SQL执行，另一进程删除后，迟到批次也不能重新写入。
    const result=this.db.prepare(`INSERT INTO records(id,task_id,session_id,kind,occurred_at,data_json)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tasks WHERE id=? AND is_delete=0)
      AND (?=0 OR EXISTS(SELECT 1 FROM sessions s JOIN collection_version v
        ON s.collection_revision=v.revision AND s.data_version=v.version WHERE s.id=? AND s.is_delete=0))`)
      .run(id, taskId, sessionId, kind, occurredAt, JSON.stringify(data), taskId, Number(activeOnly), sessionId);
    return result.changes ? id : null;
  }

  /** 同步批次事务：记录、批次摘要与会话计数全部成功后才提交。 */
  private flush() {
    if (!this.pending.length) return;
    const batch = this.pending.splice(0);
    storeDetails(this.db,batch.filter(r => detailKinds.has(r.kind)));
    for (const row of batch) if (!detailKinds.has(row.kind)) {
      this.db.prepare("INSERT INTO records VALUES(?,?,?,?,?,?)").run(row.id,row.taskId,row.sessionId,row.kind,row.occurredAt,JSON.stringify(row.data));
    }
    for (const sid of new Set(batch.map(r=>r.sessionId))) {
      const group = batch.filter(r=>r.sessionId===sid);
      const task = group[0].taskId;
      const count = (kind:string) => group.filter(r=>r.kind===kind).length;
      if (group.some(r => !["agent_context_review","agent_context_manual_review","human_capture_consent","post_collection_request","collection_resume_review"].includes(r.kind))) {
        this.db.prepare("UPDATE tasks SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE id=?").run(task);
        this.db.prepare("UPDATE sessions SET is_valid=0,validated_at=NULL,validity_reason='evidence_changed' WHERE task_id=?").run(task);
      }
      this.db.prepare(`UPDATE sessions SET change_seq=change_seq+1,event_count=event_count+?,snapshot_count=snapshot_count+?,
        batch_count=batch_count+?,request_count=request_count+?,page_count=(SELECT COUNT(*) FROM pages WHERE session_id=?) WHERE id=?`)
        .run(count("trajectory"),count("browser_snapshot"),count("telemetry_batch"),count("request"),sid,sid);
      if (group.some(r=>["collection_completed","collection_resumed","collection_started","post_collection_request"].includes(r.kind))
          || ((count("trajectory") || count("request")) && this.db.prepare("SELECT completed FROM sessions WHERE id=?").get(sid)?.completed)) {
        const life = this.lifecycleRecords(task).filter(r=>r.sessionId===sid);
        const windows = requestWindows(life);
        const requests = this.records(task).filter(r=>r.sessionId===sid && requestInWindow(r,windows)).length;
        this.db.prepare("UPDATE sessions SET completed=?,request_count=? WHERE id=?").run(Number(windows.has(sid)),requests,sid);
      }
    }
  }

  transaction<T>(write: () => T): T {
    if (this.writing) return write();
    this.db.exec(this.mysql ? "START TRANSACTION" : "BEGIN IMMEDIATE");
    this.writing = true;
    try { const result = write(); this.flush(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
    finally { this.writing=false; this.pending=[]; this.locked.clear(); }
  }

  existingTelemetryEventIds(taskId: string, sessionId: string, eventIds: string[]): Set<string> {
    if (!eventIds.length) return new Set();
    // 每批一次查询，复用已有 task/kind 索引；不新增表或索引、不扫描其他任务。
    const placeholders = eventIds.map(() => "?").join(",");
    if (this.mysql) return new Set(this.db.prepare(`SELECT id FROM detail_ids WHERE session_id=? AND kind='trajectory' AND id IN (${placeholders})`).all(sessionId,...eventIds).map(r=>String(r.id)));
    const rows = this.db.prepare(`SELECT json_extract(data_json,'$.eventId') AS eventId FROM records
      WHERE task_id=? AND kind='trajectory' AND session_id=?
      AND json_extract(data_json,'$.eventId') IN (${placeholders})`).all(taskId, sessionId, ...eventIds) as unknown as { eventId: string }[];
    return new Set(rows.map(row => row.eventId));
  }

  records(taskId: string): ResearchRecord[] {
    this.flush();
    const rows = this.db.prepare("SELECT id,task_id,session_id,kind,occurred_at,data_json FROM records WHERE task_id=? AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=records.task_id AND t.is_delete=0) ORDER BY occurred_at,id")
      .all(taskId) as unknown as Array<{ id: string; task_id: string; session_id: string; kind: string; occurred_at: string; data_json: string }>;
    const result = rows.map((row) => ({
      id: row.id, taskId: row.task_id, sessionId: row.session_id,
      kind: row.kind.replace(/^unlinked_/,""), occurredAt: row.occurred_at,
      data: JSON.parse(row.data_json) as Record<string, unknown>,
    }));
    return this.mysql ? [...result,...readDetails(this.db,taskId)].sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||a.id.localeCompare(b.id)) : result;
  }

  allRecords(): ResearchRecord[] {
    if (this.mysql) throw new Error("Use the streaming session archive");
    const rows = this.db.prepare("SELECT id,task_id,session_id,kind,occurred_at,data_json FROM records WHERE EXISTS(SELECT 1 FROM tasks t WHERE t.id=records.task_id AND t.is_delete=0) ORDER BY occurred_at,id")
      .all() as unknown as Array<{ id: string; task_id: string; session_id: string; kind: string; occurred_at: string; data_json: string }>;
    return rows.map((row) => ({
      id: row.id, taskId: row.task_id, sessionId: row.session_id,
      kind: row.kind, occurredAt: row.occurred_at,
      data: JSON.parse(row.data_json) as Record<string, unknown>,
    }));
  }

  recordCounts() {
    const rows = this.db.prepare("SELECT kind,COUNT(*) AS count FROM records WHERE EXISTS(SELECT 1 FROM tasks t WHERE t.id=records.task_id AND t.is_delete=0) GROUP BY kind")
      .all() as unknown as Array<{ kind: string; count: number }>;
    return Object.fromEntries(rows.map((row) => [row.kind, row.count])) as Record<string, number>;
  }

  /** 生命周期判定只读取文档身份，不加载截图、上下文或坐标正文。 */
  lifecycleRecords(taskId: string): ResearchRecord[] {
    this.flush();
    const life = this.db.prepare(`SELECT id,task_id,session_id,kind,occurred_at,
      CASE WHEN kind='trajectory' THEN json_object('documentId',json_extract(data_json,'$.documentId')) ELSE data_json END AS data
      FROM records WHERE task_id=? AND kind IN ('collection_started','collection_completed','collection_resumed','trajectory')`).all(taskId)
      .map(row => ({id:String(row.id),taskId:String(row.task_id),sessionId:String(row.session_id),kind:String(row.kind),occurredAt:String(row.occurred_at),data:JSON.parse(String(row.data))}));
    return this.mysql ? [...life,...readDetails(this.db,taskId,true)] : life;
  }

  saveVerdict(verdict: TaskVerdict): void {
    if (this.mysql && !this.writing) return this.transaction(()=>this.saveVerdict(verdict));
    this.flush();
    // SAVEPOINT既可独立执行，也可嵌入采集收尾事务，判定与有效位同步提交。
    if (!this.mysql) this.db.exec("SAVEPOINT sample_verdict");
    try {
      if (!this.getTask(verdict.taskId)) { if (!this.mysql) this.db.exec("RELEASE sample_verdict"); return; }
      this.db.prepare(this.mysql ? "INSERT INTO verdicts VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status),verified_at=VALUES(verified_at),data_json=VALUES(data_json)" : `INSERT INTO verdicts(task_id,status,verified_at,data_json) VALUES(?,?,?,?)
        ON CONFLICT(task_id) DO UPDATE SET status=excluded.status,verified_at=excluded.verified_at,data_json=excluded.data_json`)
        .run(verdict.taskId, verdict.status, verdict.verifiedAt, JSON.stringify(verdict));
      const sessions = Number(this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE task_id=?").get(verdict.taskId)!.n);
      // 任务级判定不得冒充多份会话各自成功；旧多会话保留但不自动认定有效。
      const lifecycle = this.lifecycleRecords(verdict.taskId);
      const completion = activeCompletion(lifecycle);
      const ended = !!completion && lifecycle.some(row => row.kind === "collection_started" && row.sessionId === completion.sessionId);
      // 旧版业务判定也不能绕过目前统一的有效开始/结束要求。
      const manual = this.db.prepare("SELECT manual_invalidated FROM tasks WHERE id=?").get(verdict.taskId)?.manual_invalidated === 1;
      const valid = !manual && verdict.status === "passed" && verdict.qualityPassed === true && sessions === 1 && ended;
      const reason = manual ? "manual_invalidated" : valid ? "passed" : sessions !== 1 ? "session_not_unique" : verdict.status !== "passed" ? "task_not_passed" : !verdict.qualityPassed ? "quality_not_passed" : "lifecycle_incomplete";
      this.db.prepare("UPDATE tasks SET is_valid=?,validated_at=?,validity_reason=? WHERE id=?").run(Number(valid),verdict.verifiedAt,reason,verdict.taskId);
      this.db.prepare("UPDATE sessions SET is_valid=?,validated_at=?,validity_reason=? WHERE task_id=?").run(Number(valid),verdict.verifiedAt,reason,verdict.taskId);
      if (!this.mysql) this.db.exec("RELEASE sample_verdict");
    } catch(error) { if (!this.mysql) this.db.exec("ROLLBACK TO sample_verdict; RELEASE sample_verdict"); throw error; }
  }

  /** 软删除按样本事务同步任务与全部会话；原始记录、编号、判定和票据保留。 */
  deleteSample(taskId: string, reason: string): void {
    if (this.mysql && !this.writing) return this.transaction(()=>this.deleteSample(taskId,reason));
    this.flush();
    if (!this.mysql) this.db.exec("SAVEPOINT sample_deletion");
    try {
      const task = this.db.prepare("SELECT is_delete FROM tasks WHERE id=?").get(taskId);
      if (!task) throw new Error("Sample not found");
      if (task.is_delete !== 1) {
        this.db.prepare("UPDATE tasks SET is_delete=1,deleted_at=?,deletion_reason=?,is_valid=0,validity_reason='deleted' WHERE id=?")
          .run(new Date().toISOString(),reason,taskId);
        this.db.prepare("UPDATE sessions SET is_delete=1,is_valid=0,validity_reason='deleted' WHERE task_id=?").run(taskId);
      }
      if (!this.mysql) this.db.exec("RELEASE sample_deletion");
    } catch (error) { if (!this.mysql) this.db.exec("ROLLBACK TO sample_deletion; RELEASE sample_deletion"); throw error; }
  }

  /** 管理员人工排除独立于任务判定，重验不得悄悄恢复；原始记录不删除。 */
  invalidateSample(taskId: string, reason: string, auditRequestId = ""): void {
    if (this.mysql && !this.writing) return this.transaction(()=>this.invalidateSample(taskId,reason,auditRequestId));
    this.flush();
    if (!this.mysql) this.db.exec("SAVEPOINT manual_invalidation");
    try {
      const task = this.db.prepare("SELECT manual_invalidated FROM tasks WHERE id=?").get(taskId);
      if (!task) throw new Error("Sample not found");
      if (task.manual_invalidated !== 1) {
        const at = new Date().toISOString();
        for (const session of this.db.prepare("SELECT id FROM sessions WHERE task_id=?").all(taskId)) {
          this.record(taskId,String(session.id),"sample_invalidated",{reason,invalidatedAt:at,actor:"administrator",auditRequestId},at);
        }
        this.db.prepare("UPDATE tasks SET manual_invalidated=1,invalidated_at=?,invalidation_reason=?,is_valid=0,validated_at=NULL,validity_reason='manual_invalidated' WHERE id=?").run(at,reason,taskId);
        this.db.prepare("UPDATE sessions SET is_valid=0,validated_at=NULL,validity_reason='manual_invalidated' WHERE task_id=?").run(taskId);
      }
      if (!this.mysql) this.db.exec("RELEASE manual_invalidation");
    } catch(error) {if (!this.mysql) this.db.exec("ROLLBACK TO manual_invalidation; RELEASE manual_invalidation");throw error;}
  }

  getVerdict(taskId: string) {
    const row = this.db.prepare("SELECT data_json FROM verdicts WHERE task_id=?").get(taskId) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as TaskVerdict : null;
  }

  businessRows<T>(kind: "carts" | "orders" | "payments"): T[] {
    const rows = this.db.prepare("SELECT data_json FROM business_state WHERE kind=? ORDER BY id")
      .all(kind) as unknown as Array<{ data_json: string }>;
    return rows.map((row) => JSON.parse(row.data_json) as T);
  }

  saveBusinessRows(kind: "carts" | "orders" | "payments", rows: Array<{ sessionId: string; id?: string }>) {
    const insert = this.db.prepare(this.mysql ? "INSERT INTO business_state VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE data_json=VALUES(data_json)" : `INSERT INTO business_state(kind,id,session_id,data_json) VALUES(?,?,?,?)
      ON CONFLICT(kind,id) DO UPDATE SET data_json=excluded.data_json`);
    this.db.exec(this.mysql ? "START TRANSACTION" : "BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        const id = kind === "carts" ? row.sessionId : row.id;
        if (!id) throw new Error(`Missing ${kind} business row id`);
        insert.run(kind, id, row.sessionId, JSON.stringify(row));
        if(this.mysql) this.db.prepare("UPDATE sessions SET change_seq=change_seq+1 WHERE id=?").run(row.sessionId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() { this.db.close(); }
}

export function openCollectionDatabase(dataDir: string) {
  // 只打开一个采集库；兼容已有路径，防止升级时误建空库或改写历史样本。
  const driver = process.env.TRACECART_DB_DRIVER ?? "sqlite";
  if (driver === "mysql") return {collection:new ResearchDatabase("mysql",true)};
  if (existsSync(path.join(dataDir,".mysql-only"))) throw new Error("SQLite retired. Load storage.env before running this command");
  if (driver !== "sqlite") throw new Error("Unknown storage driver");
  const previousPath = path.join(dataDir, "research-test", "data.sqlite");
  const file = path.resolve(process.env.TRACECART_DB ?? process.env.TRACECART_TEST_DB
    ?? (existsSync(previousPath) ? previousPath : path.join(dataDir, "data.sqlite")));
  return { collection: new ResearchDatabase(file) };
}
