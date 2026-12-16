import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {hash} from "@node-rs/argon2";
import {readFileSync} from "node:fs";
import {issueTask} from "../runtime/task-service.ts";
import {openCollectionDatabase} from "../runtime/research-db.ts";
import {createApplication} from "../runtime/app.ts";

const env=process.env;
assert.equal(env.TRACECART_DB_DRIVER,"mysql");
assert.match(env.TRACECART_DATA_DIR,/storage-check\/qa-data$/);
const qa=env.TRACECART_MYSQL_DATABASE==="tracecart_qa_cutover";
assert.ok(qa||env.TRACECART_MYSQL_DATABASE==="tracecart");
const {collection:c}=openCollectionDatabase(env.TRACECART_DATA_DIR);
const now=()=>new Date().toISOString();
const task=issueTask({label:"script",sourceSubtype:"script.http_client",scenarioId:"purchase",batchId:"storage-qa"});
const sid=randomUUID(),pageViewId=randomUUID(),documentId=randomUUID(),eventId=randomUUID();
const session={sessionId:sid,startedAt:now(),collectionTaskId:task.id,label:task.label,sourceSubtype:task.sourceSubtype,requestCount:1,trajectoryCount:2};
const data={sessionId:sid,pageViewId,documentId};
try {
  assert.throws(()=>c.db.prepare("UPDATE tracecart_history.sessions SET completed=0 WHERE 1=0").run(),/DENIED/);
  if (qa) {
    c.issue(task,task.id,"2099-01-01");
    assert.equal(c.claim(task.id,session).id,task.id);
    assert.equal(c.claim(task.id,session),null);
    c.upsertSession(session);
    Object.assign(env,{TRACECART_SURFACE:"storefront",LOG_LEVEL:"error"});
    const {app:store}=await createApplication();
    try {
      await store.ready();
      const cookies={tc_session:store.signCookie(sid)};
      const html=await store.inject({url:"/",cookies,headers:{accept:"text/html"}});
      assert.equal(html.statusCode,200);
      const seed=JSON.parse(decodeURIComponent(html.body.match(/name="browser-page-context" content="([^"]+)"/)[1]));
      const api=await store.inject({url:"/api/session",cookies,headers:{"x-request-id":randomUUID(),"x-browser-document-id":seed.documentId,
        "x-browser-page-id":seed.pageViewId,"x-browser-page-sequence":"1","x-browser-page-route":"/"}});
      assert.equal(api.statusCode,200);
      const payload={expectedSessionId:sid,events:[{id:randomUUID(),pageViewId:seed.pageViewId,eventType:"page_view",route:"/",sequence:1,payload:{documentId:seed.documentId}}]};
      for(const n of [1,0]){
        const event=await store.inject({url:"/api/events",method:"POST",cookies,payload});
        assert.equal(event.statusCode,200);
        assert.equal(event.json().accepted,n);
      }
      const projected=c.records(task.id).filter(r=>r.data.pageViewId===seed.pageViewId);
      assert.equal(projected.filter(r=>r.kind==="request").length,2);
      assert.equal(projected.filter(r=>r.kind==="trajectory").length,1);
      console.log("HTML, API, telemetry and replay share one page OK");
    } finally {await store.close();}
    if(!c.records(task.id).some(r=>r.kind==="collection_started")) c.record(task.id,sid,"collection_started",{startedAt:session.startedAt});
    c.transaction(()=>{
      c.record(task.id,sid,"request",{...data,requestId:randomUUID(),pageRoute:"/",appReceivedAt:now()});
      c.record(task.id,sid,"telemetry_batch",{...data});
      for (const id of [eventId,randomUUID()]) c.record(task.id,sid,"trajectory",{...data,eventId:id,route:"/",eventType:"page_view",clientTimestamp:now(),payloadJson:"{}"});
    });
    assert(c.existingTelemetryEventIds(task.id,sid,[eventId]).has(eventId));
    assert.throws(()=>c.record(task.id,sid,"trajectory",{...data,eventId}),/DUP_ENTRY/);
    assert.throws(()=>c.record(task.id,sid,"request",{...data,documentId:randomUUID(),requestId:randomUUID()}),/REFERENCED/);
    assert.equal(c.db.prepare("SELECT count(*) n FROM page_data_blocks WHERE session_id=?").get(sid).n,5);
    c.saveBusinessRows("carts",[{sessionId:sid}]);
    c.transaction(()=>{
      c.record(task.id,sid,"collection_completed",{completedAt:now()});
      c.saveVerdict({taskId:task.id,status:"passed",verifiedAt:now(),qualityPassed:true,qualityChecks:{},checks:{},reasons:[]});
    });
    assert.equal(c.db.prepare("SELECT is_valid FROM sessions WHERE id=?").get(sid).is_valid,1);
    assert.equal(c.records(task.id).filter(r=>r.kind==="trajectory").length,3);
    console.log("QA write/claim, rollback, page ownership, deduplication and completion OK");
  }
  const password=randomUUID();
  Object.assign(env,{ADMIN_PASSWORD_HASH:await hash(password),PUBLIC_ORIGIN:"http://localhost",CONTROL_ORIGIN:"http://localhost",TRACECART_SURFACE:"control",LOG_LEVEL:"error"});
  const {app}=await createApplication();
  try {
    const login=await app.inject({method:"POST",url:"/api/admin/login",payload:{password},headers:{origin:env.CONTROL_ORIGIN}});
    assert.equal(login.statusCode,200);
    const cookies={tc_admin:login.cookies[0].value};
    async function get(url,method="GET",status=200,headers={}) {
      const res=await app.inject({method,url,cookies,headers:{origin:env.CONTROL_ORIGIN,...headers}});
      assert.equal(res.statusCode,status,url+" "+res.statusCode);
      return res;
    }
    const start=Date.now();
    const summary=(await get("/api/admin/summary")).json();
    console.log("summary ms",Date.now()-start,summary.totals);
    const list=(await get("/api/admin/review/tasks")).json();
    assert.equal(list.total,summary.totals.sessions);
    const check=async id=>{
      const root="/api/admin/review/tasks/"+id;
      const detail=(await get(root)).json();
      const sample=detail.sessions[0];
      const ref=(await get("/api/admin/review/samples/"+sample.sampleId)).json();
      assert.equal(ref.taskId,id);
      await get(root+"/sessions/"+sample.id+"/trajectory");
    };
    if (qa) await check(task.id);
    const old=c.db.prepare("SELECT task_id FROM tracecart_history.sessions WHERE completed=1 AND is_valid=1 LIMIT 1").get();
    await check(old.task_id);
    if (env.VERIFIED) {
      const [sessions,requests,trajectories]=JSON.parse(readFileSync(env.VERIFIED,"utf8")).valid;
      const live=c.db.prepare("SELECT COUNT(*) n,SUM(request_count) r,SUM(event_count) e FROM sessions WHERE is_valid=1 AND completed=1 AND is_delete=0").get();
      assert.equal(sessions+live.n,summary.totals.sessions);
      assert.equal(requests+Number(live.r),summary.totals.requests);
      assert.equal(trajectories+Number(live.e),summary.totals.trajectories);
      const {jobId}=(await get("/api/admin/export","POST",202)).json();
      console.log("job",jobId);
      for(let i=0;i<900;i++){
        await new Promise(r=>setTimeout(r,2000));
        const status=(await get("/api/admin/export/"+jobId)).json();
        assert(!status.failed);
        if(status.archive){
          const range=await get(status.archive.url,"GET",206,{range:"bytes=0-511"});
          assert.equal(range.rawPayload.length,512);
          await get(status.archive.url,"GET",416,{range:"bytes="+status.archive.bytes+"-"});
          console.log("archive OK",status.archive.bytes);
          break;
        }
        assert(i<899);
      }
    }
    console.log("review OK");
  } finally {await app.close();}
} finally {c.close();}
