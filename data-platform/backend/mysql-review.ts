import { createHash } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { decode } from "@msgpack/msgpack";
export function unpackBlock(bytes: Uint8Array, checksum: string) {
  if (createHash("sha256").update(bytes).digest("hex") !== checksum) throw new Error("Damaged page block");
  return decode(zstdDecompressSync(bytes)) as ResearchRecord[];
}


import type { ResearchRecord } from "../../contracts/research";
import type { QueryStore } from "../../contracts/query-store";

type DB = Pick<QueryStore,"prepare">;
export const unionStores = (sql:string) => ["","tracecart_history."].map(prefix=>sql.replaceAll("@db.",prefix)).join(" UNION ALL ");
export const summarySQL = unionStores(`SELECT s.sample_id,s.data_json,t.data_json AS task,s.request_count AS requests,
  s.event_count AS trajectories,s.snapshot_count AS snapshots,s.batch_count AS batches
  FROM @db.sessions s JOIN @db.tasks t ON t.id=s.task_id
  WHERE s.completed=1 AND s.is_delete=0 AND s.is_valid=1 AND t.is_delete=0`);

export function reviewSQL(where:string, count=false) {
  const projection = count ? "COUNT(*) AS n" : `t.data_json AS task,v.data_json AS verdict,
    t.is_valid AS isValid,t.manual_invalidated AS manualInvalidated,t.validated_at AS validatedAt,t.validity_reason AS validityReason,
    s.requests AS requestCount,s.events AS trajectoryCount,s.version AS dataVersion,t.task_version AS taskRevision,
    t.task_sequence AS taskSequence,t.sample_id AS sampleId,s.started AS collectedAt,t.issued_at AS issued,t.id AS uuid,
    (SELECT MAX(expires_at) FROM @db.tickets k WHERE k.task_id=t.id) AS expiresAt,
    (SELECT MAX(used_at) FROM @db.tickets k WHERE k.task_id=t.id) AS usedAt`;
  return unionStores(`SELECT ${projection} FROM @db.tasks t JOIN
    (SELECT task_id,MIN(started_at) started,MIN(data_version) version,SUM(request_count) requests,SUM(event_count) events
     FROM @db.sessions WHERE completed=1 AND is_delete=0 GROUP BY task_id) s ON s.task_id=t.id
    ${count ? "" : "LEFT JOIN @db.verdicts v ON v.task_id=t.id"} ${where.replaceAll("completed_sessions","(SELECT task_id,sample_id FROM @db.sessions WHERE completed=1 AND is_delete=0)")}`);
}

export function reviewEvidence(db:DB, task:string, kinds:string[], session?:string):ResearchRecord[] {
  const params = [task,...kinds,...session?[session]:[]];
  const filter = `s.task_id=? AND s.completed=1 AND s.is_delete=0 AND r.kind IN (${kinds.map(()=>"?").join(",")})${session?" AND s.id=?":""}`;
  const blocks = db.prepare(unionStores(`SELECT r.payload,r.checksum FROM @db.page_data_blocks r JOIN @db.sessions s ON s.id=r.session_id WHERE ${filter}`)).all(...params,...params);
  const result = blocks.flatMap(b=>unpackBlock(b.payload as Uint8Array,String(b.checksum)).map(row=>{
    if (!Array.isArray(row)) return row;
    const [,id,taskId,sessionId,kind,occurredAt,json] = row;
    return {id,taskId,sessionId,kind,occurredAt,data:JSON.parse(json)};
  }));
  const rawKinds = [...kinds,...kinds.map(k=>"unlinked_"+k)];
  const raw = db.prepare(`SELECT r.* FROM records r JOIN sessions s ON s.id=r.session_id WHERE ${filter.replace("IN (","IN ("+kinds.map(()=>"?,").join(""))}`)
    .all(task,...rawKinds,...session?[session]:[]);
  for(const r of raw) result.push({id:String(r.id),taskId:task,sessionId:String(r.session_id),kind:String(r.kind).replace(/^unlinked_/,""),occurredAt:String(r.occurred_at),data:JSON.parse(String(r.data_json))});
  return result.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||a.id.localeCompare(b.id));
}
