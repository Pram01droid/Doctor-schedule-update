"""
Doctor Management System - local server

Serves the website files and lets the page save changes back to output.json,
which acts as the database. Also resets every doctor's weekavailability to
defaultavailability each Sunday at 23:55.

Run:  python3 server.py
Open: http://localhost:8000
"""

import json
import os
import threading
import time
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"  # local only: the save endpoint has no server-side login
PORT = 8000
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_FILE = os.path.join(BASE_DIR, "output.json")
RESET_CHECK_SECONDS = 30

data_lock = threading.Lock()  # one writer at a time


# ---------- JSON file helpers ----------

def read_data():
    with open(DATA_FILE, encoding="utf-8") as f:
        return json.load(f)


def write_data(data):
    """Write to a temp file first, then swap it in, so a crash never leaves half a file."""
    temp_file = DATA_FILE + ".tmp"
    with open(temp_file, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(temp_file, DATA_FILE)


def is_valid_payload(payload):
    """The page must send {"doctors": [...], "chambers": [...]}."""
    return (
        isinstance(payload, dict)
        and isinstance(payload.get("doctors"), list)
        and isinstance(payload.get("chambers"), list)
        and all(isinstance(d, dict) and "id" in d and "name" in d for d in payload["doctors"])
    )


# ---------- Weekly availability reset ----------

def last_reset_boundary(now):
    """Most recent Sunday 23:55 at or before `now`."""
    days_since_sunday = (now.weekday() + 1) % 7  # Monday=0 ... Sunday=6
    boundary = (now - timedelta(days=days_since_sunday)).replace(
        hour=23, minute=55, second=0, microsecond=0
    )
    if boundary > now:
        boundary -= timedelta(days=7)
    return boundary


def reset_availability_if_due():
    """Reset once per week. Also catches up if the server was off at 23:55."""
    now = datetime.now()
    boundary = last_reset_boundary(now)
    with data_lock:
        data = read_data()
        last_reset = data.get("lastReset")
        if not last_reset:
            # First run: start tracking from now without touching current schedules
            data["lastReset"] = now.isoformat(timespec="seconds")
            write_data(data)
            return
        if datetime.fromisoformat(last_reset) >= boundary:
            return
        for doctor in data.get("doctors", []):
            if doctor.get("defaultavailability"):
                doctor["weekavailability"] = json.loads(json.dumps(doctor["defaultavailability"]))
        data["lastReset"] = now.isoformat(timespec="seconds")
        write_data(data)
    print(f"[{now:%Y-%m-%d %H:%M}] Availability reset to default for the new week")


def reset_loop():
    while True:
        try:
            reset_availability_if_due()
        except Exception as error:  # keep the loop alive
            print("Reset check failed:", error)
        time.sleep(RESET_CHECK_SECONDS)


# ---------- HTTP handler ----------

class RequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def end_headers(self):
        # Always fetch a fresh output.json instead of a cached copy
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        if self.path != "/api/save":
            self.send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"error": "Invalid JSON"})
            return
        if not is_valid_payload(payload):
            self.send_json(400, {"error": "Expected doctors and chambers lists"})
            return

        with data_lock:
            current = read_data()
            current["doctors"] = payload["doctors"]
            current["chambers"] = payload["chambers"]  # lastReset is kept
            write_data(current)
        self.send_json(200, {"ok": True})

    def send_json(self, status, body):
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


def main():
    threading.Thread(target=reset_loop, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), RequestHandler)
    print(f"Serving on http://localhost:{PORT}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped")


if __name__ == "__main__":
    main()
