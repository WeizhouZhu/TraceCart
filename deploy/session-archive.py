"""Build an authenticated download offline. Memory use is bounded by one session."""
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

def aggregate(cur, db, meta):
    sid,sample,task,session,verdict,_,nreq,nev,nsnap,nbatch=meta
    rows=sorted(records(cur,db,sid),key=lambda r:(r["occurredAt"],r["id"]))
    start=min(r["data"].get("startedAt") or r["occurredAt"] for r in rows if r["kind"]=="collection_started")
    end=max(r["data"].get("completedAt") or r["occurredAt"] for r in rows if r["kind"]=="collection_completed")
    pages={}
    out=dict(sampleId=sample,session=json.loads(session),task=json.loads(task),verdict=json.loads(verdict),
             unassignedRequests=[],unassignedEvents=[],browser_snapshots=[],telemetry_batches=[],
             business=[],agent_contexts=[],transitions=[])
    cur.execute(f"SELECT kind,id,data_json FROM {db}.business_state WHERE session_id=%s ORDER BY kind,id",(sid,))
    out["business_state"]=[dict(kind=k,id=i,data=json.loads(v)) for k,i,v in cur]
    req=ev=0
    for row in rows:
        kind,d=row["kind"],row["data"]
        if kind in ("trajectory","request","post_collection_request"):
            event=kind=="trajectory"
            if not event and (row["occurredAt"]<start or (d.get("appReceivedAt") or row["occurredAt"])>end):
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
            out["browser_snapshots"].append(row)
        elif kind=="telemetry_batch":
            out["telemetry_batches"].append(row)
        elif kind.startswith("agent_context"):
            out["agent_contexts"].append(row)
        else:
            out["business"].append(row)
    if (req,ev,len(out["browser_snapshots"]),len(out["telemetry_batches"]))!=(nreq,nev,nsnap,nbatch):
        raise ValueError("session totals disagree: "+sample)
    out["pages"]=list(pages.values())
    for page in pages.values():
        for key,clock in [("events","clientTimestamp"),("requests","clientStartedAt")]:
            page[key].sort(key=lambda r:(r["data"].get(clock) or r["occurredAt"],r["data"].get("sequence") or r["data"].get("clientRequestSequence") or 0))
        if page.get("previousPageViewId"):
            out["transitions"].append(dict(previousPageViewId=page["previousPageViewId"],pageViewId=page["pageViewId"]))
    return zstd.ZstdCompressor(level=3).compress(msgpack.packb(out,use_bin_type=True))

def add(tar,name,data):
    entry=tarfile.TarInfo(name)
    entry.size=len(data)
    tar.addfile(entry,io.BytesIO(data))

def build(root,job):
    cache=root/"session-cache"
    cache.mkdir(exist_ok=True)
    with (cache/"lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        for folder in root.glob("job-*"):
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
            snapshot=sha(dump(entries))
            previous=cache/"full.json"
            if previous.exists():
                info=json.loads(previous.read_text())
                old=root/info["job"]/"sessions.tar"
                if info["digest"]==snapshot and old.is_file() and time.time()-old.stat().st_mtime<82800 and old.stat().st_size==info["size"]:
                    os.link(old,job/"sessions.tar")
                    return
            seen=set()
            index=[]
            path=job/"sessions.tar.part"
            with tarfile.open(path,"w") as tar:
                for i,(db,meta) in enumerate(entries):
                    sid,sample,*_=meta
                    if sample in seen or not re.fullmatch(r"[\w-]+",sample):
                        raise ValueError("ambiguous sample")
                    seen.add(sample)
                    key=sha(dump([db,meta]))
                    blob=cache/(key+".zst")
                    check=cache/(key+".sha256")
                    data=blob.read_bytes() if blob.exists() else None
                    if not data or not check.exists() or sha(data)!=check.read_text():
                        data=aggregate(cur,db,meta)
                        atomic(blob,data)
                        atomic(check,sha(data).encode())
                    name="sessions/"+sample+".msgpack.zst"
                    add(tar,name,data)
                    index.append(dict(source=db,sampleId=sample,sessionId=sid,path=name,bytes=len(data),sha256=sha(data),requests=meta[6],events=meta[7]))
                    if i%5==0:
                        atomic(job/"progress.json",dump(dict(done=i+1,total=len(entries))))
                add(tar,"sessions.jsonl",b"".join(dump(r)+b"\n" for r in index))
                add(tar,"manifest.json",dump(dict(sessions=len(entries),scope="completed valid sessions",requests=sum(i["requests"] for i in index),events=sum(i["events"] for i in index))))
                add(tar,"schema.json",dump(dict(codec="Zstandard(MessagePack)",pageKey=["sessionId","documentId","pageViewId"],
                    fields=["sampleId","session","task","verdict","pages","transitions","unassignedRequests","unassignedEvents","browser_snapshots","telemetry_batches","business","business_state","agent_contexts"],
                    pages="requests and events contain {id,taskId,sessionId,kind,occurredAt,data}. Client timestamps where available. Only explicit transitions.")))
            path.replace(job/"sessions.tar")
            atomic(previous,dump(dict(digest=snapshot,job=job.name,size=(job/"sessions.tar").stat().st_size)))
            atomic(job/"progress.json",dump(dict(done=len(entries),total=len(entries))))

if __name__=="__main__":
    os.umask(0o077)
    job=Path(sys.argv[1]).resolve()
    job.mkdir(exist_ok=True,parents=True)
    build(job.parent,job)
