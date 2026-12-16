import {unpackBlock} from "../../data-platform/backend/mysql-review";
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { encode } from "@msgpack/msgpack";
import type { ResearchRecord } from "../../contracts/research";
import type { QueryStore } from "./mysql";

export const detailKinds = new Set(["request", "post_collection_request", "trajectory"]);

export function storeDetails(db: QueryStore, rows: ResearchRecord[]) {
  const groups = new Map<string, ResearchRecord[]>();
  for (const row of rows) {
    const { pageViewId, documentId, sessionId } = row.data;
    if (sessionId !== row.sessionId) throw new Error("Inconsistent session ID");
    if (!pageViewId || !documentId) {
      const id=String(row.kind==="trajectory"?row.data.eventId:row.data.requestId);
      db.prepare("INSERT INTO detail_ids VALUES(?,?,?)").run(id,row.sessionId,row.kind);
      // Preserve evidence outside the page graph. Never invent a page.
      db.prepare("INSERT INTO records VALUES(?,?,?,?,?,?)").run(row.id,row.taskId,row.sessionId,
        "unlinked_" + row.kind,row.occurredAt,JSON.stringify(row.data));
      continue;
    }
    const key = JSON.stringify([sessionId,documentId,pageViewId,row.kind]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key,group);
  }
  for (const group of groups.values()) {
    const {sessionId,kind,occurredAt,data} = group[0];
    const pageId = String(data.pageViewId);
    const documentId = String(data.documentId);
    const events = kind === "trajectory";
    const view = group.find(r => r.data.eventType === "page_view")?.data;
    const info = events ? JSON.parse(String(view?.payloadJson || "{}")) : data;
    const route = String(view?.route ?? data.pageRoute ?? data.route ?? "").split(/[?#]/)[0];
    const args = [pageId, sessionId, documentId, route, info.previousPageViewId ?? null,
      info.pageSequence ?? null, info.documentRequestId ?? null, events ? 0 : group.length, events ? group.length : 0];
    db.prepare(`INSERT INTO pages(page_view_id,session_id,document_id,route,previous_page_view_id,
      page_sequence,document_request_id,request_count,event_count) VALUES(?,?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE request_count=request_count+VALUES(request_count),event_count=event_count+VALUES(event_count),
      previous_page_view_id=COALESCE(previous_page_view_id,VALUES(previous_page_view_id)),
      page_sequence=COALESCE(page_sequence,VALUES(page_sequence)),
      document_request_id=COALESCE(document_request_id,VALUES(document_request_id))`).run(...args);
    const ids = group.map(r => String(events ? r.data.eventId : r.data.requestId));
    db.prepare("INSERT INTO detail_ids(id,session_id,kind) VALUES " + ids.map(() => "(?,?,?)").join(","))
      .run(...ids.flatMap(id => [id,sessionId,kind]));
    const payload = zstdCompressSync(encode(group));
    const checksum = createHash("sha256").update(payload).digest("hex");
    db.prepare(`INSERT INTO page_data_blocks(session_id,document_id,page_view_id,kind,occurred_at,record_count,payload,checksum)
      VALUES(?,?,?,?,?,?,?,?)`).run(sessionId,documentId,pageId,kind,occurredAt,group.length,payload,checksum);
  }
}

export function readDetails(db: QueryStore, taskId: string, lifecycleOnly = false) {
  const rows = db.prepare(`SELECT b.session_id,b.occurred_at,b.document_id,${lifecycleOnly ? "b.block_id" : "b.payload,b.checksum"}
    FROM sessions s JOIN page_data_blocks b ON s.id=b.session_id
    WHERE s.task_id=? AND s.is_delete=0 ${lifecycleOnly ? "AND b.kind='trajectory'" : ""}`).all(taskId);
  return rows.flatMap((row): ResearchRecord[] => lifecycleOnly ? [{
    id:String(row.block_id),taskId,sessionId:String(row.session_id),occurredAt:String(row.occurred_at),
    kind:"trajectory",data:{documentId:row.document_id}
  }] : unpackBlock(row.payload as Uint8Array,String(row.checksum)));
}
