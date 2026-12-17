"""One-time Ubuntu cutover. Run inside storage-check after the validation jobs."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time
import urllib.request

import pymysql

root=Path("/srv/tracecart")
work=root/"shared/data/storage-check"
data=root/"shared/data/collection"
source=data/"research-test/data.sqlite"
backup=root/"shared/data/backups/storage-cutover/before.sqlite"
current=root/"current"
services=["tracecart","tracecart-control"]
release=root/"releases"/("mysql-"+time.strftime("%Y%m%d%H%M%S"))
dropins=[Path("/etc/systemd/system")/(name+".service.d")/"80-storage.conf" for name in services]
marker=data/".mysql-only"

def require(condition,reason):
    if not condition:
        raise RuntimeError(reason)

def run(*args):
    subprocess.run(args,check=True,timeout=90)

def change(target):
    tmp=root/"current.mysql-next"
    tmp.symlink_to(target)
    tmp.replace(current)

def check_ports():
    for port in [3100,3102]:
        for attempt in range(35):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health",timeout=3) as res:
                    result=json.load(res)
                    if result["status"]=="ok" and result["dataVersion"]==version and result["collectionRevision"]==revision:
                        print(port,"health OK",flush=True)
                        break
            except OSError:
                pass
            time.sleep(1)
        else:
            raise RuntimeError(f"health failed on {port}")

def stamp():
    paths=[source,Path(str(source)+"-wal")]
    return [(p.stat().st_ino,p.stat().st_size,p.stat().st_mtime_ns) if p.exists() else None for p in paths]

def check_source():
    require(stamp()==baseline and guard.execute("PRAGMA data_version").fetchone()==data_version,
            "Online SQLite changed. Take a new snapshot and verify again.")

if __name__=="__main__":
    os.umask(0o077)
    os.chdir(work)
    previous=current.resolve(strict=True)
    require(previous.name=="20261209235822-f573b7229c41" and not marker.exists(),"unexpected current release")
    require(not any(path.exists() for path in dropins),"storage override already present")
    require((work/"storage.env").stat().st_mode & 0o077 == 0,"private storage environment required")
    report=json.loads(Path("verified.json").read_text())
    archive=json.loads(Path("archive-verified.json").read_text())
    require(archive["valid"]==report["valid"] and archive["records"]==report["records"],"export verification missing")
    require("review OK" in Path("full.log").read_text() and "archive OK" in Path("full.log").read_text(),"admin smoke failed")
    guard=sqlite3.connect(source.as_uri()+"?mode=ro",uri=True)
    data_version=guard.execute("PRAGMA data_version").fetchone()
    baseline=stamp()
    for info in baseline:
        require(not info or info[2]<backup.stat().st_mtime_ns,"SQLite changed after snapshot")
    # SQLite backup writes the first pages before its mtime stabilizes. Require the
    # last live write to predate the snapshot start, recorded by the backup script.
    require(all(not item or item[2]<Path("snapshot.py").stat().st_mtime_ns for item in baseline),"source newer than backup start")
    version,revision=guard.execute("SELECT version,revision FROM collection_version").fetchone()
    require(not guard.execute("SELECT 1 FROM tickets WHERE used_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') LIMIT 1").fetchone(),"unused live ticket")
    require(not guard.execute("SELECT 1 FROM sessions WHERE started_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 hours') LIMIT 1").fetchone(),"recent session needs review")
    for table,summary in report.items():
        if table!="valid" and table!="records":
            require(table in ["tasks","sessions","tickets","verdicts","sample_counters","collection_version","business_state"],"unexpected table")
            require(guard.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]==summary["rows"],"online count differs")
    conn=pymysql.connect(host="10.1.0.5",user="root",password=os.environ["TRACECART_MYSQL_PASSWORD"],database="tracecart",autocommit=True)
    with conn.cursor() as c:
        c.execute("SELECT version,revision FROM collection_version")
        require(c.fetchone()==(version,revision),"collection revision mismatch")
        c.execute("SELECT COUNT(*) FROM tasks")
        require(c.fetchone()==(0,),"new database is in use")
        c.execute("SELECT COUNT(*),SUM(record_count) FROM tracecart_history.migration_checks")
        require(c.fetchone()==(report["sessions"]["rows"],report["records"]["rows"]),"history mismatch")
        c.execute("SELECT COUNT(*) FROM tracecart_history.sample_counters h LEFT JOIN sample_counters n ON n.scenario_id=h.scenario_id WHERE n.last_sequence IS NULL OR n.last_sequence<h.last_sequence")
        require(c.fetchone()==(0,),"unsafe counter")
        c.execute("SELECT IS_FREE_LOCK('tracecart_history_copy')")
        require(c.fetchone()==(1,),"migration running")
    # Publish only the validated production tar and the immutable session blobs it references.
    imports=work/"qa-data/exports"
    cache=imports/"session-cache"
    info=json.loads((cache/"full.json").read_text())
    job=info["job"]
    require(job.startswith("research-") and "/" not in job and info["size"]==archive["bytes"],"wrong cached archive")
    exports=data/"exports"
    dest=exports/"session-cache"
    dest.mkdir(mode=0o700,exist_ok=True)
    (exports/job).mkdir(mode=0o700,exist_ok=True)
    hashes=set((imports/job/"sessions.checksums").read_text().splitlines())
    require(len(hashes)==report["valid"][0],"incomplete cache")
    checks=[f for f in cache.glob("*.sha256") if f.read_text() in hashes]
    require(len(checks)==len(hashes),"missing cache entries")
    for path in [imports/job/"sessions.tar",*checks,*(f.with_suffix(".count") for f in checks),*(f.with_suffix(".zst") for f in checks)]:
        target=exports/path.relative_to(imports)
        if not target.exists():
            os.link(path,target)
    (dest/"full.json").write_bytes((cache/"full.json").read_bytes())
    run("cp","-a",work/"candidate",release)
    run("install","-m","600",work/"storage.env",root/"shared/storage.env")
    run("cp","-a",work/"pylibs",release/"pylibs")
    config=work/"override.conf"
    config.write_text("[Service]\nEnvironmentFile=/srv/tracecart/shared/storage.env\n")
    env=root/"shared/storage.env"
    env.write_text(env.read_text().replace(str(work/"pylibs"),str(release/"pylibs")))
    check_source()
    (work/"previous-release").write_text(str(previous))
    try:
        run("sudo","-n","systemctl","stop",*services)
        check_source()
        for file in dropins:
            run("sudo","-n","install","-D","-m","644",config,file)
        marker.touch(exist_ok=False)
        change(release)
        run("sudo","-n","systemctl","daemon-reload")
        run("sudo","-n","systemctl","start",*services)
        check_ports()
        with conn.cursor() as c:
            c.execute("CREATE TABLE IF NOT EXISTS tracecart_history.sealed_history (digest CHAR(64) NOT NULL)")
            c.execute("INSERT INTO tracecart_history.sealed_history VALUES(%s)",(report["records"]["sha256"],))
        print("Switched",release,flush=True)
    except BaseException:
        with conn.cursor() as c:
            c.execute("SELECT COUNT(*) FROM tasks")
            require(c.fetchone()==(0,),"MySQL already accepted writes. Reconcile before rollback.")
        run("sudo","-n","systemctl","stop",*services)
        change(previous)
        for file in dropins:
            if file.exists():
                run("sudo","-n","unlink",file)
        marker.unlink(missing_ok=True)
        run("sudo","-n","systemctl","daemon-reload")
        run("sudo","-n","systemctl","start",*services)
        check_ports()
        raise
    finally:
        guard.close()
        conn.close()
