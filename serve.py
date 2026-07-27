#!/usr/bin/env python3
"""
PTM dashboard server: static files + on-demand refresh.

  GET  /                → dashboard (static files from this directory)
  POST /refresh         → run fetch_data.py in the background (deduped)
  GET  /refresh/status  → {running, startedAt, finishedAt, ok, detail, dataMtime}

Bound to 127.0.0.1 only. Run by the com.jeremiah.ptm-dashboard.server LaunchAgent.
"""

import json
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORT = 8742

STATE_LOCK = threading.Lock()
STATE = {"running": False, "startedAt": None, "finishedAt": None, "ok": None, "detail": ""}


def run_refresh():
    try:
        # Cloud-synced folders (iCloud Documents) occasionally throw transient
        # EDEADLK/EAGAIN on file reads — retry the whole run a couple of times.
        for attempt in range(3):
            proc = subprocess.run(
                [sys.executable, str(HERE / "fetch_data.py")],
                capture_output=True, text=True, timeout=600, cwd=str(HERE),
            )
            if proc.returncode == 0:
                break
            time.sleep(3)
        tail = "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-4:])
        with STATE_LOCK:
            STATE.update(ok=(proc.returncode == 0), detail=tail)
    except Exception as e:
        with STATE_LOCK:
            STATE.update(ok=False, detail=f"{type(e).__name__}: {e}")
    finally:
        with STATE_LOCK:
            STATE.update(running=False, finishedAt=time.time())


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE), **kwargs)

    def log_message(self, fmt, *args):  # keep server.log quiet
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/refresh/status"):
            with STATE_LOCK:
                st = dict(STATE)
            data = HERE / "data.json"
            st["dataMtime"] = data.stat().st_mtime if data.exists() else None
            self._json(st)
            return
        super().do_GET()

    def do_POST(self):
        if self.path != "/refresh":
            self._json({"error": "not found"}, 404)
            return
        with STATE_LOCK:
            if STATE["running"]:
                self._json({"started": False, "alreadyRunning": True}, 202)
                return
            STATE.update(running=True, startedAt=time.time(), finishedAt=None, ok=None, detail="")
        threading.Thread(target=run_refresh, daemon=True).start()
        self._json({"started": True})


def materialize_all():
    """Pre-download any iCloud-evicted (dataless) files so reads never EDEADLK."""
    for f in HERE.iterdir():
        if f.is_file():
            try:
                with open(f, "rb") as fh:
                    fh.read(1)
            except OSError:
                try:
                    subprocess.run(["brctl", "download", str(f)],
                                   capture_output=True, timeout=30)
                except Exception:
                    pass


if __name__ == "__main__":
    threading.Thread(target=materialize_all, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
