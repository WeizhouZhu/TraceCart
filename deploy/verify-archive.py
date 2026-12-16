"""Validate every member against the migration report and the SQLite sample set."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import tarfile

import msgpack
import zstandard

def require(condition, why):
    if not condition:
        raise ValueError(why)

def verify(path,source,report):
    src=sqlite3.connect(source.resolve(strict=True).as_uri()+"?mode=ro",uri=True)
    expected=dict(src.execute("SELECT sample_id,id FROM completed_sessions WHERE is_valid=1"))
    found={}
    details={}
    totals=[0,0,0,0]
    unassigned=[0,0]
    with tarfile.open(path,"r|",bufsize=1024*1024) as tar:
        for entry in tar:
            require(entry.isfile(),"unexpected tar member")
            blob=tar.extractfile(entry).read()
            if entry.name in {"schema.json","manifest.json","sessions.jsonl"}:
                require(entry.name not in details,"duplicate index")
                details[entry.name]=blob
                continue
            data=msgpack.unpackb(zstandard.ZstdDecompressor().decompress(blob),raw=False)
            sample=data["sampleId"]
            sid=data["session"]["sessionId"]
            task=data["task"]["id"]
            require(sample not in found and expected.get(sample)==sid,"sample mismatch")
            require(entry.name==f"sessions/{sample}.msgpack.zst","sample filename")
            require(data["verdict"]["taskId"]==task,"verdict mismatch")
            pages=set()
            counts=[0,0]
            def check(rows,kind,page=None):
                for r in rows:
                    require(r["sessionId"]==sid and r["taskId"]==task,"record ownership")
                    d=r["data"]
                    if kind is not None:
                        require(r["kind"] in (("request","post_collection_request") if kind==0 else ("trajectory",)),"wrong kind")
                        pair=(d.get("documentId"),d.get("pageViewId"))
                        require(pair==page if page else not all(pair),"wrong page")
                        counts[kind]+=1
            for page in data["pages"]:
                key=page["documentId"],page["pageViewId"]
                require(key not in pages and all(key),"invalid page")
                pages.add(key)
                check(page["requests"],0,key)
                check(page["events"],1,key)
            for i,name in enumerate(["unassignedRequests","unassignedEvents"]):
                check(data[name],i)
                unassigned[i]+=len(data[name])
            for name in ["browser_snapshots","telemetry_batches","business","agent_contexts"]:
                check(data[name],None)
            found[sample]=(sid,hashlib.sha256(blob).hexdigest(),len(blob),*counts)
            for i,n in enumerate([1,*counts,len(pages)]):
                totals[i]+=n
    require(set(found)==set(expected),"incomplete sample set")
    require(totals==report["valid"],f"aggregate mismatch {totals}")
    manifest=json.loads(details["manifest.json"])
    require([manifest[k] for k in ("sessions","requests","events")]==totals[:3],"manifest totals")
    require(json.loads(details["schema.json"])["fields"],"schema missing")
    checksums=[]
    for line in details["sessions.jsonl"].splitlines():
        r=json.loads(line)
        checksums.append(r["sha256"])
        require(r["path"]=="sessions/"+r["sampleId"]+".msgpack.zst","invalid index path")
        require(found.pop(r["sampleId"])==tuple(r[k] for k in ("sessionId","sha256","bytes","requests","events")),"index mismatch")
    require(not found,"unindexed files")
    path.with_suffix(".checksums").write_text("\n".join(checksums))
    return dict(valid=totals,unassigned=unassigned,bytes=path.stat().st_size,records=report["records"])

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for name in ["archive","source","report","output"]:
        parser.add_argument(name,type=Path)
    args=parser.parse_args()
    result=verify(args.archive,args.source,json.loads(args.report.read_text()))
    args.output.write_text(json.dumps(result)+"\n")
    print(result)
