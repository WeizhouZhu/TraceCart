"""Run from storage-check before the initial import. Refuse to overwrite backups."""
import os
from pathlib import Path
import sqlite3
import sys

os.umask(0o077)
folder=Path("../backups/storage-cutover")
folder.mkdir(exist_ok=True,parents=True)
target=folder/((sys.argv[1] if len(sys.argv)>1 else "before")+".sqlite")
target.touch(exist_ok=False)
src=sqlite3.connect("file:../collection/research-test/data.sqlite?mode=ro",uri=True)
dst=sqlite3.connect(target)
try:
    src.backup(dst,pages=8192)
    if dst.execute("PRAGMA quick_check").fetchall()!=[("ok",)]:
        raise ValueError("backup integrity check failed")
    print("backup OK")
finally:
    dst.close()
    src.close()
