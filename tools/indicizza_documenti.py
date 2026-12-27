#!/usr/bin/env python3
"""Indicizza i PDF di una cartella nella tabella `documento`.
Uso: python3 tools/indicizza_documenti.py turni.db RES_DATAS/pdf
"""
import hashlib
import pathlib
import sqlite3
import sys

if len(sys.argv) != 3:
    sys.exit(__doc__)
root = pathlib.Path(__file__).resolve().parent.parent
db = sqlite3.connect(sys.argv[1])
db.executescript((root / "data" / "schema.sql").read_text(encoding="utf-8"))
with db:
    for f in sorted(pathlib.Path(sys.argv[2]).glob("*.pdf")):
        raw = f.read_bytes()
        db.execute(
            "INSERT INTO documento (percorso, titolo, mime, byte, sha256) VALUES (?,?,?,?,?) "
            "ON CONFLICT(percorso) DO UPDATE SET byte=excluded.byte, sha256=excluded.sha256, indicizzato=datetime('now')",
            (f.as_posix(), f.stem.replace("_", " "), "application/pdf", len(raw), hashlib.sha256(raw).hexdigest()),
        )
        print("indicizzato", f.as_posix())
