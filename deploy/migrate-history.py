"""Read an immutable SQLite backup, copy or verify complete history in bounded batches."""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import time

import msgpack
import pymysql
import zstandard as zstd

TABLES = ("tasks", "tickets", "sessions", "verdicts", "business_state",
          "sample_counters", "collection_version")
DETAIL = {"trajectory", "request", "post_collection_request"}
STATS = ("completed", "request_count", "event_count", "snapshot_count", "batch_count", "page_count")
compress = zstd.ZstdCompressor(level=3)
decompress = zstd.ZstdDecompressor()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def connect():
    return pymysql.connect(host=os.getenv("TRACECART_MYSQL_HOST", "10.1.0.5"),
        port=int(os.getenv("TRACECART_MYSQL_PORT", "3306")),
        user=os.getenv("TRACECART_MYSQL_USER", "root"),
        password=os.environ["TRACECART_MYSQL_PASSWORD"], charset="utf8mb4",
        connect_timeout=8, read_timeout=120, write_timeout=120)


def create_tables(src, cur):
    cur.execute("CREATE DATABASE IF NOT EXISTS tracecart_history CHARACTER SET utf8mb4 COLLATE utf8mb4_bin")
    cur.execute("USE tracecart_history")
    for name in TABLES:
        cols = []
        for _, key, kind, *_ in src.execute(f"pragma table_info({name})"):
            sql_type = "BIGINT" if kind == "INTEGER" else "LONGTEXT" if key in (
                "data_json", "invalidation_reason", "deletion_reason") else "VARCHAR(255)"
            cols.append(f"\x60{key}\x60 {sql_type}")
            if key in ("id", "session_id", "task_id", "sample_id", "issued_at"):
                cols.append(f"INDEX ({key})")
        if name == "sessions":
            cols.extend(s + " BIGINT DEFAULT 0" for s in STATS)
        cur.execute(f"CREATE TABLE IF NOT EXISTS {name} (source_row BIGINT PRIMARY KEY," +
                    ",".join(cols) + ") ENGINE=InnoDB")
    cur.execute("""CREATE TABLE IF NOT EXISTS page_data_blocks (
        block_id BIGINT AUTO_INCREMENT PRIMARY KEY, session_id VARCHAR(100), document_id VARCHAR(100),
        page_view_id VARCHAR(100), kind VARCHAR(64), record_count INT, payload LONGBLOB, checksum CHAR(64),
        INDEX lookup(session_id,kind), INDEX by_page(page_view_id)) ENGINE=InnoDB""")
    cur.execute("""CREATE TABLE IF NOT EXISTS migration_checks (
        session_id VARCHAR(100) PRIMARY KEY, digest CHAR(64), record_count BIGINT) ENGINE=InnoDB""")


def digest(rows):
    return hashlib.sha256(msgpack.packb(rows, use_bin_type=True)).hexdigest()


def metadata(src, cur, name, write):
    cols = [r[1] for r in src.execute(f"pragma table_info({name})")]
    names = "source_row," + ",".join(cols)
    rows = src.execute(f"SELECT rowid,* FROM {name} ORDER BY rowid").fetchall()
    if write:
        cur.execute(f"DELETE FROM {name}")
        if rows:
            cur.executemany(f"INSERT INTO {name} ({names}) VALUES (" +
                            ",".join(["%s"]*(1+len(cols))) + ")", rows)
    cur.execute(f"SELECT {names} FROM {name} ORDER BY source_row")
    require(rows == list(cur.fetchall()), name + " metadata mismatch")
    return {"rows": len(rows), "sha256": digest(rows)}


def blocks(rows):
    groups = collections.defaultdict(list)
    counts = collections.Counter()
    pages = set()
    requests = []
    start, end = "0000", "9999"
    for row in rows:
        _, _, _, sid, kind, stamp, raw = row
        counts[kind] += 1
        doc = page = None
        if kind in DETAIL:
            data = json.loads(raw)
            doc, page = data.get("documentId"), data.get("pageViewId")
            if page and doc:
                pages.add((doc, page))
            if kind != "trajectory":
                requests.append((stamp, data.get("appReceivedAt") or stamp))
        elif kind == "collection_started":
            start = min(start if start!="0000" else "9999",json.loads(raw).get("startedAt") or stamp)
        elif kind == "collection_completed":
            end = max(end if end!="9999" else "0000",json.loads(raw).get("completedAt") or stamp)
        groups[sid, doc, page, kind].append(row)
    chunks = []
    for key, group in groups.items():
        size = 8 if key[3] == "agent_context_chunk" else 256
        for i in range(0, len(group), size):
            batch = group[i:i+size]
            payload = compress.compress(msgpack.packb(batch, use_bin_type=True))
            chunks.append((*key, len(batch), payload, hashlib.sha256(payload).hexdigest()))
    return chunks, (sum(stamp >= start and received <= end for stamp, received in requests),
                    counts["trajectory"], counts["browser_snapshot"], counts["telemetry_batch"], len(pages))


def verify_blocks(cur, sid, expected):
    cur.execute("""SELECT document_id,page_view_id,kind,record_count,payload,checksum
                   FROM page_data_blocks WHERE session_id=%s""", (sid,))
    restored = []
    for doc, page, kind, count, payload, checksum in cur:
        require(hashlib.sha256(payload).hexdigest() == checksum, "block checksum")
        batch = msgpack.unpackb(decompress.decompress(payload), raw=False, use_list=False)
        require(len(batch) == count, "block count")
        for row in batch:
            require(row[3] == sid and row[4] == kind, "wrong session/kind")
            if kind in DETAIL:
                data = json.loads(row[6])
                require((doc, page) == (data.get("documentId"), data.get("pageViewId")), "wrong page")
        restored.extend(batch)
    require(sorted(restored) == expected, "source and destination record mismatch")


def migrate(source, verify_only):
    src = sqlite3.connect(source.resolve(strict=True).as_uri()+"?mode=ro", uri=True)
    src.execute("PRAGMA query_only=ON")
    src.execute("PRAGMA mmap_size=8589934592")
    src.execute("BEGIN")
    require(not src.execute("PRAGMA foreign_key_check").fetchone(), "orphaned history")
    expected = {r[0] for r in src.execute("SELECT id FROM completed_sessions")}
    sessions = src.execute("SELECT task_id,id FROM sessions ORDER BY rowid").fetchall()
    summaries = {}
    start = time.time()
    with connect() as db, db.cursor() as cur:
        if verify_only:
            cur.execute("USE tracecart_history")
        else:
            cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='tracecart_history' AND table_name='sealed_history'")
            require(cur.fetchone()[0]==0,"history sealed, use --verify-only")
            create_tables(src, cur)
            cur.execute("SELECT GET_LOCK('tracecart_history_copy',0)")
            require(cur.fetchone()[0] == 1, "another history import is running")
        for table in TABLES:
            summaries[table] = metadata(src, cur, table, not verify_only)
        db.commit()
        total = 0
        hashes = []
        for index, (task, sid) in enumerate(sessions, 1):
            rows = src.execute("""SELECT rowid,* FROM records WHERE task_id=? AND session_id=?
                                  """, (task, sid)).fetchall()
            rows.sort()
            total += len(rows)
            fingerprint = digest(rows)
            hashes.append((sid, fingerprint))
            batch, stats = blocks(rows)
            values = (int(sid in expected), *stats, sid)
            if not verify_only:
                cur.execute("SELECT digest FROM migration_checks WHERE session_id=%s", (sid,))
                if cur.fetchone() != (fingerprint,):
                    cur.execute("DELETE FROM page_data_blocks WHERE session_id=%s", (sid,))
                    cur.executemany("""INSERT INTO page_data_blocks
                        (session_id,document_id,page_view_id,kind,record_count,payload,checksum)
                        VALUES (%s,%s,%s,%s,%s,%s,%s)""", batch)
                    cur.execute("REPLACE INTO migration_checks VALUES(%s,%s,%s)", (sid,fingerprint,len(rows)))
                cur.execute("UPDATE sessions SET " + ",".join(x+"=%s" for x in STATS)+" WHERE id=%s", values)
            verify_blocks(cur, sid, rows)
            cur.execute("SELECT "+",".join(STATS)+" FROM sessions WHERE id=%s", (sid,))
            require(cur.fetchone() == values[:-1], "summary mismatch")
            db.commit()
            if index % 50 == 0 or index == len(sessions):
                print(index, "/", len(sessions), total, "records verified", round(time.time()-start), "seconds", flush=True)
        require(total == src.execute("SELECT COUNT(*) FROM records").fetchone()[0], "source record count")
        cur.execute("SELECT SUM(record_count) FROM page_data_blocks")
        require(cur.fetchone()[0] == total, "destination record count")
        summaries["records"] = {"rows":total, "sha256":digest(hashes)}
        cur.execute("""SELECT COUNT(*), SUM(request_count),SUM(event_count),SUM(page_count)
            FROM sessions WHERE completed=1 AND is_valid=1""")
        summaries["valid"] = list(map(int,cur.fetchone()))
        print(json.dumps(summaries,sort_keys=True), flush=True)
        return summaries


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source",type=Path)
    parser.add_argument("--verify-only",action="store_true")
    parser.add_argument("--report",type=Path,required=True)
    args = parser.parse_args()
    require(not args.report.exists() or args.verify_only,"existing report, use --verify-only")
    report = migrate(args.source, args.verify_only)
    args.report.write_text(json.dumps(report,indent=2)+"\n")
