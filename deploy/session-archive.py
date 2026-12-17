"""Build an authenticated download offline. Memory use is bounded by one session."""
import datetime
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import time

import msgpack
import pymysql
import zstandard as zstd

def sha(data):
    return hashlib.sha256(data).hexdigest()

def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()

def atomic(target, blob):
    tmp = target.with_suffix(target.suffix+".part")
    tmp.write_bytes(blob)
    tmp.replace(target)

def records(cur, db, sid):
    cur.execute(f"SELECT payload,checksum,record_count FROM {db}.page_data_blocks WHERE session_id=%s ORDER BY block_id",(sid,))
    for payload,checksum,count in cur:
        if sha(payload)!=checksum:
            raise ValueError("block checksum")
        rows=msgpack.unpackb(zstd.ZstdDecompressor().decompress(payload),raw=False)
        if len(rows)!=count:
            raise ValueError("block size")
        for row in rows:
            if isinstance(row,list):
                _,rid,task,session,kind,at,raw=row
                row=dict(id=rid,taskId=task,sessionId=session,kind=kind,occurredAt=at,data=json.loads(raw))
            if row["sessionId"]!=sid:
                raise ValueError("wrong block owner")
            yield row
    if db!="tracecart_history":
        cur.execute(f"SELECT id,task_id,kind,occurred_at,data_json FROM {db}.records WHERE session_id=%s",(sid,))
        for rid,task,kind,at,raw in cur:
            yield dict(id=rid,taskId=task,sessionId=sid,kind=kind.removeprefix("unlinked_"),occurredAt=at,data=json.loads(raw))

def timestamp(raw):
    if not isinstance(raw,str):
        return None
    try:
        value=datetime.datetime.fromisoformat(raw.replace("Z","+00:00"))
        return round(value.timestamp()*1000) if value.tzinfo else None
    except (ValueError,OverflowError,OSError):
        return None


CONTROL = {"client_ready", "telemetry_ready", "document_end", "page_activity", "client_component_error"}

REQUEST_TIMING = (
    "serverReceivedAt", "appReceivedAt", "bodyParsedAt", "responseReadyAt",
    "responseFinishedAt", "appReceivedMonotonicNs", "responseFinishedMonotonicNs",
    "durationMs", "timingMethod", "serverTimestampSemantics",
)
EVENT_TIMING = ("serverReceivedAt",)

def project(sample):
    result={"pages":[],"unassignedRequests":[],"unassignedEvents":[]}
    # Reindex only local topology. The session ID, sample number and absolute dates stay out.
    def first_client_time(p):
        values=[timestamp(e["data"].get("clientTimestamp")) for e in p["events"] if e["data"].get("eventType") not in CONTROL]
        values.extend(timestamp(e["data"].get("clientStartedAt")) for e in p["requests"])
        return min((v for v in values if v is not None),default=float("inf"))
    pages=sorted(sample["pages"], key=lambda p:(first_client_time(p),p.get("pageSequence") or 0))
    index={}
    documents={}
    for i,p in enumerate(pages):
        pid=p["pageViewId"]
        index[pid]=None if pid in index else i
        documents.setdefault(p["documentId"],len(documents))
    stamps=[]
    def rows(items,request):
        out=[]
        for r in items:
            d=r["data"]
            if not request and d.get("eventType") in CONTROL:
                continue
            row=dict(d, recordId=r["id"], recordKind=r["kind"], occurredAt=r["occurredAt"], taskId=r["taskId"])
            timing = REQUEST_TIMING if request else EVENT_TIMING
            row["serverTiming"] = {k: d.get(k) for k in timing if isinstance(d.get(k), (str, float, int))}
            at=timestamp(d.get("clientStartedAt" if request else "clientTimestamp"))
            row["clientOffsetMs"]=None
            if at is not None:
                stamps.append((row,at))
            out.append(row)
        # Unknown timestamps are never positioned using the server's arrival order.
        return out
    for page in pages:
        result["pages"].append(dict(page,document=documents[page["documentId"]],previous=index.get(page.get("previousPageViewId")),
            requests=rows(page["requests"],True),events=rows(page["events"],False)))
    for key in ("unassignedRequests","unassignedEvents"):
        result[key]=rows(sample.get(key,[]),key=="unassignedRequests")
    result["outsideWindowRequests"]=rows(sample["outsideWindowRequests"],True)
    if stamps:
        start=min(at for _,at in stamps)
        for row,at in stamps:
            row["clientOffsetMs"]=at-start
    for group in [*result["pages"],{"events":result["unassignedEvents"],"requests":result["unassignedRequests"]},{"events":[],"requests":result["outsideWindowRequests"]}]:
        for key in ("requests","events"):
            group[key].sort(key=lambda r:(r["clientOffsetMs"] is None,r["clientOffsetMs"] or 0,r.get("sequence",r.get("clientRequestSequence",0)) or 0))

    return result


def aggregate(cur, db, meta):
    sid,sample,task,session,verdict,_,nreq,nev,nsnap,nbatch=meta
    rows=sorted(records(cur,db,sid),key=lambda r:(r["occurredAt"],r["id"]))
    start=min(r["data"].get("startedAt") or r["occurredAt"] for r in rows if r["kind"]=="collection_started")
    end=max(r["data"].get("completedAt") or r["occurredAt"] for r in rows if r["kind"]=="collection_completed")
    pages={}
    out=dict(unassignedRequests=[],unassignedEvents=[],outsideWindowRequests=[])
    browser, business, contexts = [], [], []
    cur.execute(f"SELECT kind,id,data_json FROM {db}.business_state WHERE session_id=%s ORDER BY kind,id",(sid,))
    state=[dict(kind=k,id=i,data=json.loads(v)) for k,i,v in cur]
    snapshots=batches=0
    req=ev=0
    for row in rows:
        kind,d=row["kind"],row["data"]
        if kind in ("trajectory","request","post_collection_request"):
            event=kind=="trajectory"
            if not event and (row["occurredAt"]<start or (d.get("appReceivedAt") or row["occurredAt"])>end):
                out["outsideWindowRequests"].append(row)
                continue
            req+=int(not event)
            ev+=int(event)
            pid,doc=d.get("pageViewId"),d.get("documentId")
            if not pid or not doc:
                out["unassignedEvents" if event else "unassignedRequests"].append(row)
                continue
            page=pages.setdefault((doc,pid),dict(documentId=doc,pageViewId=pid,requests=[],events=[]))
            page["events" if event else "requests"].append(row)
            view=event and d.get("eventType")=="page_view"
            info=json.loads(d.get("payloadJson") or "{}") if view else d
            if view or "route" not in page:
                page["route"]=d.get("pageRoute") or d.get("route")
            for key in ("pageSequence","previousPageViewId","documentRequestId"):
                if isinstance(info,dict) and info.get(key):
                    page[key]=info[key]
        elif kind=="browser_snapshot":
            browser.append(row)
            snapshots+=1
        elif kind=="telemetry_batch":
            batches+=1
        elif kind.startswith("agent_context"):
            contexts.append(row)
        elif not kind.startswith("collection_") and kind not in ("human_capture_consent","sample_invalidated"):
            business.append(row)
    if (req,ev,snapshots,batches)!=(nreq,nev,nsnap,nbatch):
        raise ValueError("session totals disagree: "+sample)
    out["pages"]=list(pages.values())
    features=project(out)
    session_data=json.loads(session)
    for k in ("collectionLinkId","captureMode","humanCapture","label","sourceSubtype","trajectoryCount"):
        session_data.pop(k,None)
    result=json.loads(verdict) if verdict else {}
    for k in ("qualityChecks","qualityPassed"):
        result.pop(k,None)
    features.update(session=session_data, browserSnapshots=browser, business=business,
                    businessState=state, agentContexts=contexts, verdict=result)
    events=len(features["unassignedEvents"])+sum(len(p["events"]) for p in features["pages"])
    counts=dict(events=events,browserSnapshots=snapshots,outsideWindowRequests=len(out["outsideWindowRequests"]),
                business=len(business),businessState=len(state),agentContexts=len(contexts))
    return zstd.ZstdCompressor(level=3).compress(msgpack.packb(features,use_bin_type=True)),counts

def add(tar,name,data):
    entry=tarfile.TarInfo(name)
    entry.size=len(data)
    tar.addfile(entry,io.BytesIO(data))

def build(root,job):
    cache=root/"session-cache"
    cache.mkdir(exist_ok=True)
    with (cache/"lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        for folder in root.glob("research-*"):
            if re.fullmatch("job-[0-9a-f-]{36}",folder.name) and folder!=job and time.time()-folder.stat().st_mtime>86400:
                shutil.rmtree(folder)
        live=os.getenv("TRACECART_MYSQL_DATABASE","tracecart")
        if not re.fullmatch("tracecart(_qa_[a-z0-9]+)?",live):
            raise ValueError("Unexpected database")
        with pymysql.connect(host=os.getenv("TRACECART_MYSQL_HOST","10.1.0.5"),port=int(os.getenv("TRACECART_MYSQL_PORT","3306")),
              user=os.environ["TRACECART_MYSQL_USER"],password=os.environ["TRACECART_MYSQL_PASSWORD"],charset="utf8mb4",
              read_timeout=90,connect_timeout=8) as conn,conn.cursor() as cur:
            cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            cur.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
            entries=[]
            for db in ("tracecart_history",live):
                rev="m.digest" if db!=live else "s.change_seq"
                join="JOIN tracecart_history.migration_checks m ON m.session_id=s.id" if db!=live else ""
                cur.execute(f"""SELECT s.id,s.sample_id,t.data_json,s.data_json,v.data_json,{rev},s.request_count,s.event_count,s.snapshot_count,s.batch_count
                  FROM {db}.sessions s JOIN {db}.tasks t ON s.task_id=t.id LEFT JOIN {db}.verdicts v ON v.task_id=t.id {join}
                  WHERE s.is_valid=1 AND s.is_delete=0 AND t.is_delete=0 AND s.completed=1 ORDER BY s.sample_id""")
                entries.extend((db,row) for row in cur.fetchall())
            # A completed export is immutable. Concurrent downloads get independent names.
            policy=sha(Path(__file__).read_bytes())
            snapshot=sha(dump([policy,entries]))
            previous=cache/"full.json"
            if previous.exists():
                info=json.loads(previous.read_text())
                old=root/info["job"]/"sessions.tar"
                if info["digest"]==snapshot and old.is_file() and time.time()-old.stat().st_mtime<82800 and old.stat().st_size==info["size"]:
                    os.link(old,job/"sessions.tar")
                    return
            seen=set()
            index=[]
            labels=[]
            path=job/"sessions.tar.part"
            with tarfile.open(path,"w") as tar:
                for i,(db,meta) in enumerate(entries):
                    sid,sample,*_=meta
                    if sample in seen or not re.fullmatch(r"[\w-]+",sample):
                        raise ValueError("ambiguous sample")
                    seen.add(sample)
                    key=sha(dump([policy,db,meta]))
                    blob=cache/(key+".zst")
                    check=cache/(key+".sha256")
                    data=blob.read_bytes() if blob.exists() else None
                    if not (cache/(key+".count")).exists() or not data or not check.exists() or sha(data)!=check.read_text():
                        data,counts=aggregate(cur,db,meta)
                        atomic(blob,data)
                        atomic(check,sha(data).encode())
                        atomic(cache/(key+".count"),dump(counts))
                    else:
                        counts=json.loads((cache/(key+".count")).read_text())
                    name="sessions/"+sample+".msgpack.zst"
                    add(tar,name,data)
                    task=json.loads(meta[2])
                    session=json.loads(meta[3])
                    labels.append(dict(sampleId=sample,label=task["label"],sourceSubtype=task.get("sourceSubtype"),
                        actor={"human":"Human","script":"Script","ai":"Agent"}.get(task["label"],task["label"]),
                        experimentId=session.get("experimentId"),scenarioId=task.get("scenarioId"),
                        batchId=task.get("batchId"),task=task))
                    index.append(dict(sampleId=sample,path=name,bytes=len(data),sha256=sha(data),requests=meta[6],**counts))
                    if i%5==0:
                        atomic(job/"progress.json",dump(dict(done=i+1,total=len(entries))))
                add(tar,"labels.jsonl",b"".join(dump(r)+b"\n" for r in labels))
                add(tar,"sessions.jsonl",b"".join(dump(r)+b"\n" for r in index))
                add(tar,"manifest.json",dump(dict(sessions=len(entries),scope="completed valid sessions",**{
                    k:sum(i[k] for i in index) for k in ("requests","events","browserSnapshots","outsideWindowRequests","business","businessState","agentContexts")})))
                add(tar,"schema.json",dump(dict(codec="Zstandard(MessagePack)",labels="labels.jsonl joined by sampleId",
                    fields=["pages","unassignedRequests","unassignedEvents","outsideWindowRequests","session",
                            "browserSnapshots","business","businessState","agentContexts","verdict"],
                    records="Original request and event fields plus clientOffsetMs and serverTiming. Outside-window requests counted separately. Browser snapshots include data.componentsJson.",
                    grouping="labels.jsonl contains the full task. batchId is the experiment group, not telemetry.",
                    pages="Array index identifies page. document is local. previous is explicit predecessor index or null.",
                    serverTiming=dict(requests=REQUEST_TIMING, events=EVENT_TIMING,
                        missing="Absent fields are unknown. Never used for client ordering.",
                        requestsNote="appReceivedAt is arrival. Legacy serverReceivedAt may mean response completion. Monotonic values are ns strings.",
                        eventsNote="serverReceivedAt is shared by events in the same upload batch."),
                    clock="clientOffsetMs relative to earliest retained client timestamp, null if unknown.")))
            path.replace(job/"sessions.tar")
            atomic(previous,dump(dict(digest=snapshot,job=job.name,size=(job/"sessions.tar").stat().st_size)))
            atomic(job/"progress.json",dump(dict(done=len(entries),total=len(entries))))

if __name__=="__main__":
    os.umask(0o077)
    job=Path(sys.argv[1]).resolve()
    job.mkdir(exist_ok=True,parents=True)
    build(job.parent,job)
