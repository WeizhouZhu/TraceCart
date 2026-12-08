import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalReviewScenario, getReviewDetail, getReviewTrajectory, listReviewTasks } from "./admin-review";
import { ResearchDatabase } from "../../runtime/research-db";
import { issueTask } from "../../runtime/task-service";
import type { TaskVerdict } from "../../contracts/research";
import { DatabaseSync } from "node:sqlite";

function finishSample(db: ResearchDatabase, taskId: string, sessionId: string, start: string, end = start) {
  db.record(taskId, sessionId, "collection_started", {}, start);
  db.record(taskId, sessionId, "collection_completed", {}, end);
}

describe("authenticated task review projections", () => {
  it("keeps keyboard submissions in the chronology without drawing a false corner click", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-review-search-"));
    const db = new ResearchDatabase(path.join(directory, "qa.sqlite"));
    try {
      const task = issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId: "purchase", batchId: "search-review" });
      db.issue(task, "search-ticket", "2031-01-01");
      const t = (ms: number) => new Date(Date.UTC(2026, 11, 6) + ms).toISOString();
      db.claim("search-ticket", { sessionId: "search-session", startedAt: t(0) }, t(0));
      const row = (ms: number, eventType: string, pageViewId: string, route: string, fields: Record<string, unknown> = {}) =>
        db.record(task.id, "search-session", "trajectory", { eventType, pageViewId, route, clientTimestamp: t(ms), documentId: "doc", ...fields }, t(ms));
      const home = ["home", "/"] as const;
      const category = ["category", "/search?category=wellness"] as const;
      const search = ["results", "/search?category=wellness&q=PRIVATE_QUERY"] as const;
      const corner = { clientX: 0, clientY: 0, xRatio: 0, yRatio: 0, targetTrackId: "global-search-submit" };
      row(0,"page_view",...home);
      row(1,"page_view",...category);
      row(100,"input",...category,{targetTrackId:"global-search-input"});
      row(800,"key_down",...category,{targetTrackId:"global-search-input",payloadJson:JSON.stringify({code:"Enter"})});
      row(801,"change",...category);
      row(802,"click",...category,{...corner,payloadJson:JSON.stringify({pointerType:""})});
      row(950,"page_view",...search);
      row(2000,"click",...search,corner);
      row(4000,"pointer_down",...search,corner);
      row(4010,"pointer_up",...search,corner);
      row(4011,"click",...search,corner);
      row(4100,"page_view","results-2",search[1]);
      row(5200,"page_view","results-3",search[1]+"&sort=rating");
      for (const [i, routeTemplate, queryKeys] of [
        [50,"/api/store/search",["category"]],
        [150,"/api/store/search/suggestions",["q"]],
        [980,"/api/store/search",["q","category"]],
        [5260,"/api/store/search",["q","sort"]],
      ] as const) db.record(task.id,"search-session","request",{routeTemplate,queryKeys},t(i));
      finishSample(db, task.id, "search-session", t(0), t(6000));
      const result = getReviewTrajectory(db,task.id,"search-session",() => undefined,(slug) => slug === "wellness" ? "个护健康" : undefined)!;
      expect(result.pages.map((page) => page.label)).toEqual(["首页","分类浏览 · 个护健康","关键词搜索","关键词搜索","关键词搜索"]);
      expect(result.search).toEqual({inputEvents:1,suggestionRequests:1,confirmedSubmissions:2,keywordRequests:2});
      expect(result.pages[1]).toMatchObject({keyboardSearchSubmissions:[802],points:[],events:{keyboard_search_submit:1}});
      expect(result.pages[2].events).toMatchObject({click_input_unknown:1,click:1});
      expect(result.pages[2].points.filter((point) => point.kind === "click")).toEqual([{at:4011,x:0,y:0,kind:"click"}]);
      expect(JSON.stringify(result)).not.toContain("PRIVATE_QUERY");
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM records WHERE json_extract(data_json,'$.eventType')='click'").get()?.n).toBe(3);
    } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  it("样本编号持久化唯一、会话更新不丢失、按编号和额外会话后缀搜索", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-sample-id-"));
    const file = path.join(directory, "qa.sqlite");
    let db = new ResearchDatabase(file);
    const task = issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId: "recovery_stock", batchId: "sample" });
    try {
      db.issue(task, "one", "2030-01-01T00:00:00Z");
      db.claim("one", { sessionId: "s1", startedAt: "2026-01-01T00:00:00Z" }, "2026-01-01T00:00:00Z");
      db.upsertSession({ sessionId: "s1", collectionTaskId: task.id, startedAt: "2026-01-01T00:00:00Z" });
      expect(db.db.prepare("SELECT sample_id FROM sessions WHERE id='s1'").get()?.sample_id).toBe("05-0001");
      db.upsertSession({ sessionId: "s2", collectionTaskId: task.id, startedAt: "2026-01-02T00:00:00Z" });
      finishSample(db, task.id, "s1", "2026-01-01T00:00:00Z");
      expect(listReviewTasks(db, { sampleId: "05-0001-S02" }, ["recovery_stock"]).total).toBe(0);
      expect(getReviewDetail(db, task.id)?.sessions.map(s => s.sampleId)).toEqual(["05-0001"]);
      finishSample(db, task.id, "s2", "2026-01-02T00:00:00Z");
      expect(listReviewTasks(db, { sampleId: "05-0001-S02" }, ["recovery_stock"]).tasks[0]).toMatchObject({ sampleId: "05-0001", taskNumber: "05-0001" });
      expect(getReviewDetail(db, task.id)?.sessions.map(s => s.sampleId)).toEqual(["05-0001", "05-0001-S02"]);
      expect(() => db.db.prepare("UPDATE sessions SET sample_id='05-0001' WHERE id='s2'").run()).toThrow();
      db.close(); db = new ResearchDatabase(file);
      expect(getReviewDetail(db, task.id)?.task.sampleId).toBe("05-0001");
      expect(db.getTask(task.id)?.taskVersion).toBe(task.taskVersion);
    } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  it("五类统计取任务真值，旧恢复根据故障映射，不按旧会话购买类型合并", () => {
    expect(canonicalReviewScenario({ scenarioId: "coupon", recoveryFault: null })).toBe("coupon");
    expect(canonicalReviewScenario({ scenarioId: "recovery", recoveryFault: "network_error" })).toBe("recovery_network");
    expect(canonicalReviewScenario({ scenarioId: "recovery", recoveryFault: "out_of_stock" })).toBe("recovery_stock");
    expect(canonicalReviewScenario({ scenarioId: "recovery", recoveryFault: null })).toBe("unspecified");
  });
  it("旧数据库事务迁移数字版本且保持冻结JSON，编号不随筛选或后来补签改变", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-review-migrate-"));
    const file = path.join(directory, "qa.sqlite");
    const old = new DatabaseSync(file);
    const task = issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId: "compare", batchId: "migration" });
    const frozen = JSON.stringify(task);
    old.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,label TEXT NOT NULL,source_subtype TEXT NOT NULL,scenario_id TEXT NOT NULL,issued_at TEXT NOT NULL,data_json TEXT NOT NULL)");
    old.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?)").run(task.id, task.batchId, task.label, task.sourceSubtype, task.scenarioId, task.issuedAt, frozen);
    old.close();
    let db = new ResearchDatabase(file);
    try {
      expect(db.db.prepare("SELECT scenario_id,task_version,task_sequence,data_json FROM tasks WHERE id=?").get(task.id)).toMatchObject({ scenario_id: "compare", task_version: 3, task_sequence: 1, data_json: frozen });
      expect(db.db.prepare("SELECT task_version,sample_id FROM tasks WHERE id=?").get(task.id)).toMatchObject({ task_version: 3, sample_id: "01-0001" });
      expect(getReviewDetail(db, task.id)).toBeNull();
      const added = issueTask({ label: "human", sourceSubtype: "human.manual", scenarioId: "compare", batchId: "new", subjectId: "fixture" });
      db.issue({ ...added, issuedAt: "2020-01-01T00:00:00Z" }, "second-ticket", "2030-01-01T00:00:00Z");
      db.claim("second-ticket", { sessionId: "migrated", startedAt: added.issuedAt });
      finishSample(db, added.id, "migrated", added.issuedAt);
      expect(getReviewDetail(db, added.id)?.task.taskNumber).toBe("01-0002");
      expect(db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(task.id)?.sample_id).toBe("01-0001");
      expect(listReviewTasks(db, { source: "human", page: "999" }, ["compare"]).tasks[0].taskNumber).toBe("01-0002");
      // 同一任务重签多张票据不会重复出现在列表。
      db.db.prepare("INSERT INTO tickets(id,task_id,token_digest,expires_at) VALUES(?,?,?,?)").run("extra", added.id, "extra-digest", "2031-01-01T00:00:00Z");
      expect(listReviewTasks(db, { source: "human" }, ["compare"]).total).toBe(1);
      db.close(); db = new ResearchDatabase(file);
      expect(db.db.prepare("SELECT data_json FROM tasks WHERE id=?").get(task.id)?.data_json).toBe(frozen);
      expect(db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(task.id)?.sample_id).toBe("01-0001");
    } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it("分页返回总数并夹住越界页，五种类型序号独立且采集时间来自会话", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-review-pages-"));
    const db = new ResearchDatabase(path.join(directory, "qa.sqlite"));
    try {
      for (let i = 0; i < 21; i++) {
        const task = issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId: "purchase", batchId: "pages" });
        db.issue(task, `ticket-${i}`, "2030-01-01T00:00:00Z");
        const startedAt = "2026-01-01T00:00:00Z";
        db.claim(`ticket-${i}`, { sessionId: `fixture-${i}`, startedAt }, startedAt);
        finishSample(db, task.id, `fixture-${i}`, startedAt);
        if (i === 0) {
          expect(getReviewDetail(db, task.id)?.task).toMatchObject({ taskNumber: "02-0001", collectedAt: "2026-01-01T00:00:00Z" });
        }
      }
      expect(listReviewTasks(db, { scenario: "purchase" }, ["purchase"])).toMatchObject({ total: 21, page: 1, pageSize: 20, pageCount: 2, hasMore: true });
      const last = listReviewTasks(db, { scenario: "purchase", page: "999" }, ["purchase"]);
      expect(last).toMatchObject({ total: 21, page: 2, pageCount: 2, hasMore: false });
      expect(last.tasks).toHaveLength(1);
      for (const [scenarioId, prefix] of [["coupon", "03"], ["recovery_network", "04"], ["recovery_stock", "05"]] as const) {
        const task = issueTask({ label: "script", sourceSubtype: "script.playwright", scenarioId, batchId: "five-types" });
        db.issue(task, scenarioId, "2030-01-01T00:00:00Z");
        expect(db.db.prepare("SELECT sample_id FROM tasks WHERE id=?").get(task.id)?.sample_id).toBe(`${prefix}-0001`);
      }
    } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  it("joins a task to its own session and displays recorded points without private fields", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "tracecart-admin-review-"));
    const db = new ResearchDatabase(path.join(directory, "qa.sqlite"));
    try {
      const task = issueTask({ label: "human", sourceSubtype: "human.manual", scenarioId: "compare",
        batchId: "test-batch", subjectId: "PRIVATE_SUBJECT" });
      const other = issueTask({ label: "script", sourceSubtype: "script.browser", scenarioId: "purchase", batchId: "other" });
      db.issue(task, "PRIVATE_TICKET_DIGEST", "2027-01-01T00:00:00.000Z");
      db.issue(other, "DISTINCT_TICKET_DIGEST", "2027-01-01T00:00:00.000Z");
      db.claim("PRIVATE_TICKET_DIGEST", { sessionId: "session", startedAt: "2026-11-26T00:00:00.000Z", sourceIp: "PRIVATE_IP" },
        "2026-11-26T00:00:00.000Z");
      const time = (seconds: number) => `2026-11-26T00:00:0${seconds}.000Z`;
      for (const [index, eventType, pageViewId] of [
        [3, "pointer_move", "PRIVATE_PAGE"], [1, "click", "PRIVATE_PAGE"], [2, "pointer_move", "PRIVATE_PAGE"],
        [4, "click", "SECOND_PRIVATE_PAGE"], [5, "key_down", "SECOND_PRIVATE_PAGE"],
      ] as const) {
        db.record(task.id, "session", "trajectory", {
          eventType, pageViewId, clientTimestamp: time(index), route: "/search?q=PRIVATE_QUERY",
          clientX: 50, clientY: 20, viewportWidth: 100, viewportHeight: 100,
          payloadJson: JSON.stringify({ input: "PRIVATE_INPUT" }),
        }, time(5));
      }

      finishSample(db, task.id, "session", time(0), time(6));
      expect(listReviewTasks(db, { source: "human", q: "TEST-BATCH" }, ["compare", "purchase"]).tasks.map((entry) => entry.id)).toEqual([task.id]);
      expect(getReviewTrajectory(db, other.id, "session", () => undefined)).toBeNull();
      const detail = getReviewDetail(db, task.id);
      expect(detail?.task.text).toBe(task.taskText);
      expect(detail?.sessions).toEqual([{ id: "session", sampleId: "01-0001", startedAt: time(0), trajectoryCount: 5 }]);
      const result = getReviewTrajectory(db, task.id, "session", () => undefined);
      expect(result?.pages.map((entry) => entry.label)).toEqual(["关键词搜索", "关键词搜索"]);
      expect(result?.pages[0].points).toEqual([
        { at: 0, x: .5, y: .2, kind: "click" },
        { at: 1000, x: .5, y: .2, kind: "move" },
        { at: 2000, x: .5, y: .2, kind: "move" },
      ]);
      expect(result?.pages[1].events).toEqual({ click: 1, key_down: 1 });
      expect(JSON.stringify({ detail, result })).not.toContain("PRIVATE");
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});


it("有效位只承认业务及质量同时通过；新证据撤销，事务回滚和人工审计不改变有效位", () => {
  const directory=mkdtempSync(path.join(tmpdir(),"tracecart-validity-"));const db=new ResearchDatabase(path.join(directory,"qa.sqlite"));
  const task=issueTask({label:"human",sourceSubtype:"human.manual",scenarioId:"compare",batchId:"validity"});
  const flag=()=>db.db.prepare("SELECT is_valid,validity_reason FROM tasks WHERE id=?").get(task.id);
  const verdict=(status:string,qualityPassed:boolean)=>({taskId:task.id,status,qualityPassed,verifiedAt:new Date().toISOString()}) as TaskVerdict;
  try {
    db.issue(task,"v","2099-01-01");db.claim("v",{sessionId:"s",startedAt:task.issuedAt});
    expect(flag()).toMatchObject({is_valid:0,validity_reason:"evidence_changed"});
    expect(listReviewTasks(db,{},["compare"],true).total).toBe(0);
    db.saveVerdict(verdict("passed",false));expect(flag()).toMatchObject({is_valid:0});
    db.saveVerdict(verdict("incomplete",true));expect(flag()).toMatchObject({is_valid:0});
    db.saveVerdict(verdict("passed",true));expect(flag()).toMatchObject({is_valid:0,validity_reason:"lifecycle_incomplete"});
    db.record(task.id,"s","collection_started",{});db.record(task.id,"s","collection_completed",{completionId:"end"});
    db.saveVerdict(verdict("passed",true));expect(flag()).toMatchObject({is_valid:1});
    expect(listReviewTasks(db,{},["compare"],true).tasks.map(t=>t.id)).toEqual([task.id]);
    db.record(task.id,"s","agent_context_manual_review",{});expect(flag()).toMatchObject({is_valid:1});
    expect(()=>db.transaction(()=>{db.record(task.id,"s","trajectory",{});throw Error("rollback");})).toThrow("rollback");
    expect(flag()).toMatchObject({is_valid:1});
    db.record(task.id,"s","trajectory",{});expect(flag()).toMatchObject({is_valid:0,validity_reason:"evidence_changed"});
    expect(db.db.prepare("SELECT is_valid FROM sessions WHERE id='s'").get()).toMatchObject({is_valid:0});
    db.saveVerdict(verdict("passed",true));db.upsertSession({sessionId:"s2",collectionTaskId:task.id,startedAt:task.issuedAt});
    db.saveVerdict(verdict("passed",true));expect(flag()).toMatchObject({is_valid:0,validity_reason:"session_not_unique"});
  } finally {db.close();rmSync(directory,{recursive:true,force:true});}
});


it("旧HTTP误撤销可复算为有效，重启不撤销；实际新文档仍使有效位失效",()=>{
 const directory=mkdtempSync(path.join(tmpdir(),"tracecart-http-resume-"));const file=path.join(directory,"qa.sqlite");let db=new ResearchDatabase(file);
 const task=issueTask({label:"human",sourceSubtype:"human.manual",scenarioId:"compare",batchId:"resume"});const v={taskId:task.id,status:"passed",qualityPassed:true,verifiedAt:new Date().toISOString()} as TaskVerdict;
 try{
  db.issue(task,"token","2099-01-01");db.claim("token",{sessionId:"s",startedAt:task.issuedAt});
  db.record(task.id,"s","collection_started",{});db.record(task.id,"s","trajectory",{documentId:"one"});db.record(task.id,"s","collection_completed",{completionId:"end",documents:[{documentId:"one"}]});
  db.record(task.id,"s","collection_resumed",{previousCompletionId:"end",documentId:"navigation"});db.saveVerdict(v);
  expect(db.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(task.id)?.is_valid).toBe(1);
  expect(getReviewDetail(db,task.id)?.sessions).toHaveLength(1);
  db.record(task.id,"s","post_collection_request",{});expect(db.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(task.id)?.is_valid).toBe(1);
  db.close();db=new ResearchDatabase(file);expect(db.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(task.id)?.is_valid).toBe(1);
  db.record(task.id,"s","trajectory",{documentId:"two"});db.saveVerdict(v);expect(db.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(task.id)?.is_valid).toBe(0);
  expect(listReviewTasks(db,{validation:"all"},["compare"]).total).toBe(0);
  expect(getReviewDetail(db,task.id)).toBeNull();
  expect(getReviewTrajectory(db,task.id,"s",() => undefined)).toBeNull();
  db.record(task.id,"s","collection_completed",{completionId:"end-2",documents:[{documentId:"one"},{documentId:"two"}]});
  expect(listReviewTasks(db,{validation:"invalid"},["compare"]).total).toBe(1);
 }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
