#!/usr/bin/env python3
"""
Quant Dashboard server: static files, on-demand refresh, and the private trade journal.

  GET  /                → dashboard (static files from this directory)
  POST /refresh         → run fetch_data.py in the background (deduped)
  GET  /refresh/status  → {running, startedAt, finishedAt, ok, detail, dataMtime}
  GET  /journal         → {rev, savedAt, doc}
  POST /journal         → {baseRev, doc} saves a new revision; 409 if someone saved since
  POST /lookup          → {ticker} market data for a name that is not on the watchlist

Bound to 127.0.0.1 only. Run by a per-user LaunchAgent. Requests must be addressed to
this computer by name (so a web page elsewhere cannot reach it through a trick domain),
and writes must come from the dashboard itself.
"""

import json
import os
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("PTM_PORT") or 8742)
JOURNAL_DIR = Path(os.environ.get("PTM_JOURNAL_DIR") or
                   Path.home() / "Library/Application Support/ptm-dashboard-journal")
JOURNAL = JOURNAL_DIR / "journal.json"
PREVIOUS = JOURNAL_DIR / "journal.previous.json"
BACKUPS = JOURNAL_DIR / "backups"
COPY = JOURNAL_DIR.with_name(JOURNAL_DIR.name + "-copy") / "journal.json"   # in case the folder is deleted
DAILY_KEPT = 400              # daily copies; the first of each month is kept forever
MAX_BODY = 8_000_000
LOCAL_NAMES = {"localhost", "127.0.0.1", "::1"}
NOT_SERVED = {"config.local.json"}

STATE_LOCK = threading.Lock()
STATE = {"running": False, "startedAt": None, "finishedAt": None, "ok": None, "detail": ""}
JOURNAL_LOCK = threading.Lock()
LOOKUP_LOCK = threading.Lock()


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


def ensure_local(path, tries=8):
    """Force an iCloud-evicted (dataless) file back onto disk before use."""
    p = Path(path)
    for i in range(tries):
        try:
            with open(p, "rb") as f:
                f.read(1)
            return True
        except OSError:
            try:
                subprocess.run(["brctl", "download", str(p)],
                               capture_output=True, timeout=30)
            except Exception:
                pass
            time.sleep(1.5)
    return False


# ------------------------------------------------------------------- journal

def parse_journal(text):
    j = json.loads(text)
    if not isinstance(j, dict) or not isinstance(j.get("rev"), int) or not isinstance(j.get("doc"), dict) \
            or not isinstance(j["doc"].get("trades"), list):
        raise ValueError("journal is not in the expected form")
    return j


def best_copy():
    """The newest readable copy of the journal, or None."""
    best = None
    for p in [COPY, PREVIOUS, *sorted(BACKUPS.glob("journal-*.json"), reverse=True)]:
        try:
            j = parse_journal(p.read_text())
        except (OSError, ValueError):
            continue
        if best is None or j["rev"] > best["rev"]:
            best = j
    return best


def read_journal():
    """The saved journal. Deleted or damaged files are restored from the newest good copy, and a
    damaged one is set aside rather than erased. A file that exists but cannot be opened is an
    error, never 'empty': treating it as empty would let the next save overwrite it."""
    try:
        return parse_journal(JOURNAL.read_text())
    except FileNotFoundError:
        good = best_copy()
        if good is None:
            return {"rev": 0, "savedAt": None, "doc": None}
    except ValueError:            # damaged; JSONDecodeError and UnicodeDecodeError are ValueErrors
        good = best_copy()
        if good is None:
            raise
        os.replace(JOURNAL, JOURNAL_DIR / f"journal.damaged-{datetime.now():%Y-%m-%d-%H%M%S-%f}.json")
    JOURNAL_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    good["rev"] += 1              # open windows notice the change and merge what they hold
    write_private(JOURNAL, json.dumps(good, allow_nan=False))
    return good


def write_private(path, text):
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def thin_backups():
    """Keep the latest daily copies, and the first copy of every month for good."""
    seen = set()
    files = sorted(BACKUPS.glob("journal-*.json"))
    for p in files[:-DAILY_KEPT]:
        month = p.name[:len("journal-2026-01")]
        if month in seen:
            p.unlink()
        seen.add(month)


def save_journal(base_rev, doc):
    """Returns (saved, journal). Refuses when the caller did not start from the latest revision."""
    with JOURNAL_LOCK:
        cur = read_journal()
        if base_rev != cur["rev"]:
            return False, cur
        BACKUPS.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(JOURNAL_DIR, 0o700)
        if JOURNAL.exists():
            old = JOURNAL.read_text()
            write_private(PREVIOUS, old)
            daily = BACKUPS / f"journal-{datetime.now():%Y-%m-%d}.json"   # as it stood before today's first change
            if not daily.exists():
                write_private(daily, old)
                thin_backups()
        new = {"rev": cur["rev"] + 1, "savedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "doc": doc}
        text = json.dumps(new, allow_nan=False)
        write_private(JOURNAL, text)
        try:
            COPY.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            write_private(COPY, text)
        except OSError:
            pass                  # the save itself succeeded
        return True, new


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE), **kwargs)

    def log_message(self, fmt, *args):  # keep server.log quiet
        pass

    def end_headers(self):
        # always revalidate — heuristic browser caching otherwise serves stale
        # css/js/data after updates
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _local_host(self):
        """The Host header names this computer (blocks DNS-rebinding pages)."""
        try:
            return urlsplit("//" + (self.headers.get("Host") or "")).hostname in LOCAL_NAMES
        except ValueError:
            return False

    def _own_page(self):
        """The request was sent by the dashboard page itself, not by another site."""
        origin = self.headers.get("Origin")
        return (origin == "http://" + (self.headers.get("Host") or "")
                and self.headers.get("X-PTM") == "1"
                and (self.headers.get("Content-Type") or "").split(";")[0].strip() == "application/json")

    def _private(self, target):
        """Compared as files, not names: the Mac's disk treats Config.Local.JSON as the same file."""
        for n in NOT_SERVED:
            try:
                if os.path.samefile(target, HERE / n):
                    return True
            except OSError:
                pass
        return False

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 < n <= MAX_BODY:
            raise ValueError("bad request size")
        return json.loads(self.rfile.read(n))

    def do_GET(self):
        if not self._local_host():
            self._json({"error": "not allowed"}, 403)
            return
        route = urlsplit(self.path).path
        if route == "/refresh/status":
            with STATE_LOCK:
                st = dict(STATE)
            data = HERE / "data.json"
            st["dataMtime"] = data.stat().st_mtime if data.exists() else None
            self._json(st)
            return
        if route == "/journal":
            try:
                with JOURNAL_LOCK:
                    j = read_journal()
                self._json(j)
            except Exception as e:
                self._json({"error": f"The saved trades could not be read ({type(e).__name__})."}, 500)
            return
        # materialize the target file first so eviction can't 500 the request
        target = Path(self.translate_path(self.path))
        if self._private(target):
            self._json({"error": "not found"}, 404)
            return
        if target.is_file():
            ensure_local(target)
        super().do_GET()

    def do_HEAD(self):
        if not self._local_host() or self._private(Path(self.translate_path(self.path))):
            self._json({"error": "not allowed"}, 403)
            return
        super().do_HEAD()

    def do_POST(self):
        if not self._local_host():
            self._json({"error": "not allowed"}, 403)
        elif self.path == "/refresh":
            origin = self.headers.get("Origin")
            if origin and origin != "http://" + (self.headers.get("Host") or ""):
                self._json({"error": "not allowed"}, 403)
                return
            with STATE_LOCK:
                if STATE["running"]:
                    self._json({"started": False, "alreadyRunning": True}, 202)
                    return
                STATE.update(running=True, startedAt=time.time(), finishedAt=None, ok=None, detail="")
            threading.Thread(target=run_refresh, daemon=True).start()
            self._json({"started": True})
        elif self.path in ("/journal", "/lookup"):
            if not self._own_page():
                self._json({"error": "not allowed"}, 403)
                return
            try:
                body = self._body()
                (self._save if self.path == "/journal" else self._lookup)(body)
            except Exception as e:
                self._json({"error": f"{type(e).__name__}: {e}"}, 400)
        else:
            self._json({"error": "not found"}, 404)

    def _save(self, body):
        doc = body["doc"]
        if not isinstance(doc, dict) or not isinstance(doc.get("trades"), list):
            raise ValueError("not a trade journal")
        # A page loaded before the list existed sends the journal without it. Keep what is stored.
        try:
            with JOURNAL_LOCK:
                stored = (read_journal().get("doc") or {})
            for key in ("watch", "groups", "calls", "checks", "view", "surveys"):
                if key not in doc and stored.get(key):
                    doc[key] = stored[key]
            # An older page drops the parts of a trade it does not know, without changing the trade's stamp.
            kept = {t.get("id"): t for t in stored.get("trades") or [] if isinstance(t, dict)}
            doc["trades"] = [kept[t["id"]] if isinstance(t, dict) and t.get("id") in kept and kept[t["id"]].get("u") == t.get("u") else t
                             for t in doc["trades"]]
        except Exception:
            pass
        ok, j = save_journal(body["baseRev"], doc)
        if ok:
            self._json({"rev": j["rev"], "savedAt": j["savedAt"]})
        else:
            self._json(j, 409)

    def _lookup(self, body):
        ticker = str(body["ticker"]).strip().upper()
        if not (0 < len(ticker) <= 10 and ticker.isascii() and ticker.replace(".", "").replace("-", "").isalnum()):
            raise ValueError("not a ticker")
        with LOOKUP_LOCK:
            p = subprocess.run([sys.executable, str(HERE / "trade_data.py"), ticker],
                               capture_output=True, text=True, timeout=240, cwd=str(HERE))
        if p.returncode != 0:
            self._json({"error": "No data found for " + ticker}, 404)
            return
        self._json(json.loads(p.stdout))


def keep_warm():
    """Touch every file periodically so iCloud never evicts them mid-flight
    (recently-read files aren't candidates for Optimize Mac Storage eviction)."""
    while True:
        for f in HERE.iterdir():
            if f.is_file():
                ensure_local(f, tries=3)
        time.sleep(600)


class Server(ThreadingHTTPServer):
    request_queue_size = 128


if __name__ == "__main__":
    threading.Thread(target=keep_warm, daemon=True).start()
    Server(("127.0.0.1", PORT), Handler).serve_forever()
