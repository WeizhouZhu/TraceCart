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

def verify(path,source=None,report=None):
    src=sqlite3.connect(source.resolve(strict=True).as_uri()+"?mode=ro",uri=True) if source else None
    expected=dict(src.execute("SELECT sample_id,id FROM completed_sessions WHERE is_valid=1")) if src else None
    excluded=0
    found={}
    details={}
    totals=[0,0,0,0]
    unassigned=[0,0]
    extra={k:0 for k in ("browserSnapshots","outsideWindowRequests","business","businessState","agentContexts")}
    with tarfile.open(path,"r|",bufsize=1024*1024) as tar:
        for entry in tar:
            require(entry.isfile(),"unexpected tar member")
            blob=tar.extractfile(entry).read()
            if entry.name in {"schema.json","manifest.json","sessions.jsonl","labels.jsonl"}:
                require(entry.name not in details,"duplicate index")
                details[entry.name]=blob
                continue
            data=msgpack.unpackb(zstandard.ZstdDecompressor().decompress(blob),raw=False)
            sample=Path(entry.name).name.removesuffix(".msgpack.zst")
            require(sample not in found and (expected is None or sample in expected),"sample mismatch")
            require(entry.name==f"sessions/{sample}.msgpack.zst","sample filename")
            require(set(data)=={"pages","unassignedEvents","unassignedRequests","outsideWindowRequests","session","browserSnapshots","business","businessState","agentContexts","verdict"},"unexpected session fields")
            controls={"client_ready","telemetry_ready","document_end","page_activity","client_component_error"}
            pages=data["pages"]
            counts=[0,0]
            for page in pages:
                require(set(page)>={"document","previous","requests","events","pageViewId","documentId"},"unexpected page fields")
                require(page["previous"] is None or page["previous"] in range(len(pages)),"unknown predecessor")
            for i,key in enumerate(("requests","events")):
                loose=data["unassigned"+key.title()]
                unassigned[i]+=len(loose)
                for rows in [loose,*(page[key] for page in pages)]:
                    counts[i]+=len(rows)
                    last=0
                    for row in rows:
                        allowed={"serverReceivedAt"}
                        if key=="requests":
                            allowed.update({"appReceivedAt","bodyParsedAt","responseReadyAt","responseFinishedAt",
                                            "appReceivedMonotonicNs","responseFinishedMonotonicNs","durationMs",
                                            "timingMethod","serverTimestampSemantics"})
                        timing=row["serverTiming"]
                        require(isinstance(timing,dict) and timing.keys()<=allowed and
                                all(isinstance(v,(str,float,int)) for v in timing.values()),"invalid server timing")
                        at=row["clientOffsetMs"]
                        require(at is None or at>=last,"invalid client order")
                        last=float("inf") if at is None else at
                        require(row.get("eventType") not in controls,"control event")
                        require(not set(row).intersection({"batchId","batchSequence","retryCount","deliveryJson","pointerSamplingJson"}),"metadata leak")
            for snapshot in data["browserSnapshots"]:
                require(snapshot["kind"]=="browser_snapshot" and isinstance(json.loads(snapshot["data"]["componentsJson"]),dict),"browser data")
            require(all(r["kind"]!="telemetry_batch" for r in data["business"]),"telemetry leak")
            if src:
                original=[json.loads(r[-1]) for r in src.execute("SELECT * FROM records WHERE session_id=? AND kind='trajectory'",(expected[sample],))]
                removed=sum(d.get("eventType") in controls for d in original)
                require(len(original)-removed==counts[1],"wrong retained event count")
                excluded+=removed
            for k in extra: extra[k]+=len(data[k])
            found[sample]=(hashlib.sha256(blob).hexdigest(),len(blob),*counts)
            for i,n in enumerate([1,*counts,len(pages)]):
                totals[i]+=n
    original_totals=totals.copy()
    original_totals[2]+=excluded
    if expected is not None:
        require(set(found)==set(expected),"incomplete sample set")
        require(original_totals==report["valid"],f"aggregate mismatch {totals}")
    labels=[json.loads(l) for l in details["labels.jsonl"].splitlines()]
    require(len(labels)==len(found) and {r["sampleId"] for r in labels}==set(found),"label mismatch")
    require(all(set(r)=={"sampleId","label","sourceSubtype","actor","experimentId","scenarioId","batchId","task"} and r["task"]["label"]==r["label"] for r in labels),"unexpected label fields")
    manifest=json.loads(details["manifest.json"])
    require(all(manifest[k]==v for k,v in extra.items()),"extra totals")
    require([manifest[k] for k in ("sessions","requests","events")]==totals[:3],"manifest totals")
    require(json.loads(details["schema.json"])["fields"],"schema missing")
    checksums=[]
    for line in details["sessions.jsonl"].splitlines():
        r=json.loads(line)
        checksums.append(r["sha256"])
        require(r["path"]=="sessions/"+r["sampleId"]+".msgpack.zst","invalid index path")
        require(found.pop(r["sampleId"])==tuple(r[k] for k in ("sha256","bytes","requests","events")),"index mismatch")
    require(not found,"unindexed files")
    if src: path.with_suffix(".checksums").write_text("\n".join(checksums))
    return dict(valid=original_totals,downloaded=totals,unassigned=unassigned,bytes=path.stat().st_size,records=report["records"] if report else None)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("archive",type=Path)
    for name in ["source","report","output"]:
        parser.add_argument(name,type=Path,nargs="?")
    args=parser.parse_args()
    if not any((args.source,args.report,args.output)):
        print(verify(args.archive))
        raise SystemExit
    if not all((args.source,args.report,args.output)):
        parser.error("migration verification requires source, report and output")
    result=verify(args.archive,args.source,json.loads(args.report.read_text()))
    args.output.write_text(json.dumps(result)+"\n")
    print(result)
