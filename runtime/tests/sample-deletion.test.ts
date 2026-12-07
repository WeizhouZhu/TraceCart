import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ResearchDatabase } from "../research-db";
import { issueTask } from "../task-service";
import { listReviewTasks, getReviewDetail } from "../../data-platform/backend/admin-review";
import type { TaskVerdict } from "../../contracts/research";

function fixture() {
  const dir=mkdtempSync(path.join(tmpdir(),"tracecart-delete-"));
  const db=new ResearchDatabase(path.join(dir,"data.sqlite"));
  const task=issueTask({label:"script",sourceSubtype:"script.http_client",scenarioId:"purchase",batchId:"delete"});
  db.issue(task,"digest","2099-01-01");
  return {dir,db,task};
}
describe("sample soft deletion",()=>{
  it("does not reuse a number after physical cleanup and keeps session data version numeric",()=>{
    const {dir,db,task}=fixture();
    try {
      const first=String(db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(task.id)!.sample_id);
      db.db.prepare("DELETE FROM tickets WHERE task_id=?").run(task.id);db.db.prepare("DELETE FROM tasks WHERE id=?").run(task.id);
      const next={...task,id:"after-cleanup"};db.issue(next,"next","2099-01-01");db.claim("next",{sessionId:"next-session",startedAt:task.issuedAt});
      expect(db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(next.id)!.sample_id).not.toBe(first);
      expect(db.db.prepare("SELECT data_version FROM sessions").get()!.data_version).toBe(2);
      expect((db.getSession("next-session") as {dataVersion:number}).dataVersion).toBe(2);
      db.db.prepare("UPDATE sessions SET data_version=3,data_json=json_set(data_json,'$.dataVersion',3) WHERE id=?").run("next-session");
      db.upsertSession({sessionId:"next-session",collectionTaskId:next.id,startedAt:task.issuedAt});
      expect(db.db.prepare("SELECT data_version FROM sessions").get()!.data_version).toBe(3);
      expect((db.getSession("next-session") as {dataVersion:number}).dataVersion).toBe(3);
    }finally{db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it("hides empty deleted tasks in all filters, revokes ticket access and never reuses the sample number",()=>{
    const {dir,db,task}=fixture();
    try {
      const sample=db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(task.id)!.sample_id;
      db.deleteSample(task.id,"空任务");
      expect(db.getTask(task.id)).toBeNull();expect(db.listTasks()).toEqual([]);
      expect(db.taskForTicketDigest("digest")).toBeNull();expect(db.claim("digest",{sessionId:"late",startedAt:new Date().toISOString()})).toBeNull();
      for(const validation of ["all","invalid","valid"])expect(listReviewTasks(db,{validation},["purchase"],validation==="valid").total).toBe(0);
      expect(getReviewDetail(db,task.id)).toBeNull();
      const another={...task,id:"next"};db.issue(another,"next-digest","2099-01-01");
      expect(db.db.prepare("SELECT sample_id FROM tasks WHERE id='next'").get()!.sample_id).not.toBe(sample);
    }finally{db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it("preserves raw rows and frozen data, blocks stale writes and stays deleted after verification and restart",()=>{
    const {dir,db,task}=fixture();
    try {
      const session={sessionId:"s",collectionTaskId:task.id,startedAt:task.issuedAt};db.claim("digest",session);
      db.record(task.id,"s","request",{path:"/api/orders"});
      db.record(task.id,"s","collection_started",{});db.record(task.id,"s","collection_completed",{completionId:"end"});
      const verdict={taskId:task.id,status:"passed",qualityPassed:true,verifiedAt:task.issuedAt} as TaskVerdict;db.saveVerdict(verdict);
      const raw=db.db.prepare("SELECT * FROM records ORDER BY id").all();
      db.deleteSample(task.id,"人工删除");const deleted=db.db.prepare("SELECT deleted_at FROM tasks WHERE id=?").get(task.id);
      db.deleteSample(task.id,"重复请求");expect(db.db.prepare("SELECT deleted_at FROM tasks WHERE id=?").get(task.id)).toEqual(deleted);
      expect(db.db.prepare("SELECT data_json,is_delete,is_valid FROM tasks WHERE id=?").get(task.id)).toMatchObject({data_json:JSON.stringify(task),is_delete:1,is_valid:0});
      expect(db.db.prepare("SELECT is_delete,is_valid FROM sessions WHERE id='s'").get()).toMatchObject({is_delete:1,is_valid:0});
      expect(db.allRecords()).toEqual([]);expect(db.allSessions()).toEqual([]);expect(db.records(task.id)).toEqual([]);
      expect(db.getTaskForSession("s")).toBeNull();expect(db.getSession("s")).toBeNull();
      expect(db.record(task.id,"s","trajectory",{})).toBeNull();db.upsertSession(session);db.saveVerdict(verdict);
      expect(db.db.prepare("SELECT * FROM records ORDER BY id").all()).toEqual(raw);
      const reopened=new ResearchDatabase(path.join(dir,"data.sqlite"));try {expect(reopened.getTask(task.id)).toBeNull();expect(reopened.db.prepare("SELECT is_delete FROM tasks WHERE id=?").get(task.id)?.is_delete).toBe(1);}finally{reopened.close();}
    }finally{db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it("rolls back both flags when session deletion fails",()=>{
    const {dir,db,task}=fixture();
    try {
      db.claim("digest",{sessionId:"s",startedAt:task.issuedAt});
      db.db.exec("CREATE TRIGGER reject_deletion BEFORE UPDATE OF is_delete ON sessions BEGIN SELECT RAISE(ABORT,'injected failure'); END");
      expect(()=>db.deleteSample(task.id,"失败测试")).toThrow("injected failure");
      expect(db.db.prepare("SELECT is_delete,deleted_at FROM tasks WHERE id=?").get(task.id)).toMatchObject({is_delete:0,deleted_at:null});
      expect(db.db.prepare("SELECT is_delete FROM sessions").get()?.is_delete).toBe(0);
    }finally{db.close();rmSync(dir,{recursive:true,force:true});}
  });
});
