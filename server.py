"""
Doctor Management System - local server

Serves the website, handles admin login, and saves changes back to output.json,
which acts as the database. Also resets every doctor's weekavailability to
defaultavailability each Sunday at 23:55.

Admin passwords are stored only as salted hashes in admins.json (kept out of git).
Set or change a chamber's password (you will be asked to type it):
    python3 server.py --set-password "Modern, Jangipara"
Remove a chamber's admin login:
    python3 server.py --remove-admin "Modern, Jangipara"
List chambers that have an admin login:
    python3 server.py --list-admins

Run:  python3 server.py
Open: http://localhost:8000
"""

import getpass
import hashlib
import hmac
import json
import os
import secrets
import sys
import threading
import time
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"  # local only
PORT = 8000
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_FILE = os.path.join(BASE_DIR, "output.json")
ADMINS_FILE = os.environ.get("ADMINS_FILE", os.path.join(BASE_DIR, "admins.json"))
RESET_CHECK_SECONDS = 30
SESSION_HOURS = 8
HASH_ITERATIONS = 200_000
FAILED_LOGIN_DELAY_SECONDS = 1  # slows down password guessing
MIN_PASSWORD_LENGTH = 8

# Only these files are served; everything else (admins.json, server.py, ...) is not
PUBLIC_FILES = {"/": "index.html", "/index.html": "index.html", "/script.js": "script.js",
                "/styles.css": "styles.css", "/output.json": "output.json"}

data_lock = threading.Lock()      # one writer of output.json at a time
sessions = {}                     # token -> {"chamber": ..., "expires": datetime}
sessions_lock = threading.Lock()


# ---------- JSON file helpers ----------

def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, data):
    """Write to a temp file first, then swap it in, so a crash never leaves half a file."""
    temp_file = path + ".tmp"
    with open(temp_file, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(temp_file, path)


def read_data():
    return read_json(DATA_FILE)


def write_data(data):
    write_json(DATA_FILE, data)


# ---------- Admin passwords ----------

def read_admins():
    """{chamber: {"salt": hex, "hash": hex, "iterations": int}}; empty if no file yet."""
    if not os.path.exists(ADMINS_FILE):
        return {}
    return read_json(ADMINS_FILE)


def hash_password(password, salt, iterations):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations).hex()


def check_password(chamber, password):
    record = read_admins().get(chamber)
    if not record:
        return False
    expected = hash_password(password, bytes.fromhex(record["salt"]), record["iterations"])
    return hmac.compare_digest(expected, record["hash"])


def set_password(chamber, password):
    admins = read_admins()
    salt = secrets.token_bytes(16)
    admins[chamber] = {"salt": salt.hex(), "hash": hash_password(password, salt, HASH_ITERATIONS),
                       "iterations": HASH_ITERATIONS}
    write_json(ADMINS_FILE, admins)
    if os.name == "posix":
        os.chmod(ADMINS_FILE, 0o600)  # readable by this user only


# ---------- Sessions ----------

def create_session(chamber):
    token = secrets.token_urlsafe(32)
    with sessions_lock:
        sessions[token] = {"chamber": chamber, "expires": datetime.now() + timedelta(hours=SESSION_HOURS)}
    return token


def session_chamber(token):
    """The chamber a valid token belongs to, or None."""
    with sessions_lock:
        session = sessions.get(token)
        if not session:
            return None
        if session["expires"] < datetime.now():
            del sessions[token]
            return None
        return session["chamber"]


def end_session(token):
    with sessions_lock:
        sessions.pop(token, None)


# ---------- Checking a save ----------

def is_valid_payload(payload):
    """The page must send {"doctors": [...], "chambers": [...]}."""
    return (
        isinstance(payload, dict)
        and isinstance(payload.get("doctors"), list)
        and isinstance(payload.get("chambers"), list)
        and all(isinstance(d, dict) and "id" in d and "name" in d for d in payload["doctors"])
    )


def other_chamber_entries(doctor, field, chamber):
    return [e for e in doctor.get(field) or [] if e.get("chamber") != chamber]


def find_save_problem(current, payload, chamber):
    """
    Returns why a save from an admin of `chamber` is not allowed, or None if it is.
    An admin may only add, edit or delete doctors at their own chamber, and may only
    change schedule times at their own chamber. Any other difference usually means the
    page is out of date (someone else saved, or the weekly reset ran).
    """
    if payload["chambers"] != current["chambers"]:
        return "Chamber details cannot be changed here."

    old = {d["id"]: d for d in current["doctors"]}
    new = {d["id"]: d for d in payload["doctors"]}
    if len(new) != len(payload["doctors"]):
        return "Two doctors share the same id."
    known_chambers = {c["name"] for c in current["chambers"]}
    schedule_fields = ("weekavailability", "defaultavailability")

    for doctor_id, doctor in new.items():
        before = old.get(doctor_id)
        if before is None:
            # A new doctor: must work at this chamber, with times only at this chamber
            chambers = doctor.get("chambers") or []
            if chamber not in chambers or not set(chambers) <= known_chambers:
                return f"New doctor {doctor['name']} must be at {chamber} and only at known chambers."
            if any(other_chamber_entries(doctor, f, chamber) for f in schedule_fields):
                return f"New doctor {doctor['name']} can only have times at {chamber}."
            continue
        if before == doctor:
            continue
        # An edited doctor: must work at this chamber; only name, department and
        # this chamber's times may change
        if chamber not in (before.get("chambers") or []):
            return "outdated"
        allowed = {"name", "department", *schedule_fields}
        if any(before.get(k) != doctor.get(k) for k in set(before) | set(doctor) if k not in allowed):
            return "outdated"
        if any(other_chamber_entries(before, f, chamber) != other_chamber_entries(doctor, f, chamber)
               for f in schedule_fields):
            return "outdated"

    for doctor_id, before in old.items():
        if doctor_id not in new and chamber not in (before.get("chambers") or []):
            return "outdated"
    return None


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
        # Always fetch fresh files instead of cached copies
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/admin-chambers":
            # Chamber names only, for the login list; never passwords
            self.send_json(200, {"chambers": sorted(read_admins())})
            return
        if path not in PUBLIC_FILES:
            self.send_error(404)
            return
        self.path = "/" + PUBLIC_FILES[path]
        super().do_GET()

    def do_HEAD(self):
        self.send_error(405)

    def do_POST(self):
        routes = {"/api/login": self.handle_login, "/api/logout": self.handle_logout,
                  "/api/save": self.handle_save}
        handler = routes.get(self.path)
        if not handler:
            self.send_json(404, {"error": "Not found"})
            return
        payload = self.read_json_body()
        if payload is not None:
            handler(payload)

    def read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"error": "Invalid JSON"})
            return None

    def bearer_token(self):
        header = self.headers.get("Authorization", "")
        return header[len("Bearer "):] if header.startswith("Bearer ") else ""

    def handle_login(self, payload):
        chamber = payload.get("chamber") if isinstance(payload, dict) else None
        password = payload.get("password") if isinstance(payload, dict) else None
        if not isinstance(chamber, str) or not isinstance(password, str) or not check_password(chamber, password):
            time.sleep(FAILED_LOGIN_DELAY_SECONDS)
            self.send_json(401, {"error": "Invalid credentials"})
            return
        self.send_json(200, {"token": create_session(chamber), "chamber": chamber})

    def handle_logout(self, payload):
        end_session(self.bearer_token())
        self.send_json(200, {"ok": True})

    def handle_save(self, payload):
        chamber = session_chamber(self.bearer_token())
        if not chamber:
            self.send_json(401, {"error": "Please log in again"})
            return
        if not is_valid_payload(payload):
            self.send_json(400, {"error": "Expected doctors and chambers lists"})
            return

        with data_lock:
            current = read_data()
            problem = find_save_problem(current, payload, chamber)
            if problem == "outdated":
                self.send_json(409, {"error": "The doctor list changed since this page loaded. "
                                              "It has been reloaded; please make the change again."})
                return
            if problem:
                self.send_json(403, {"error": problem})
                return
            current["doctors"] = payload["doctors"]  # lastReset and chambers are kept
            write_data(current)
        self.send_json(200, {"ok": True})

    def send_json(self, status, body):
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


# ---------- Command line ----------

def command_set_password(chamber):
    known = {c["name"] for c in read_data()["chambers"]}
    if chamber not in known:
        print(f'Note: "{chamber}" is not a chamber in output.json, so this admin will see no doctors.')
    password = getpass.getpass(f'New password for "{chamber}": ')
    if len(password) < MIN_PASSWORD_LENGTH:
        sys.exit(f"Password must be at least {MIN_PASSWORD_LENGTH} characters.")
    if password != getpass.getpass("Type it again: "):
        sys.exit("Passwords did not match.")
    set_password(chamber, password)
    print(f'Password saved for "{chamber}".')


def main():
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "--set-password":
        command_set_password(args[1])
        return
    if len(args) == 2 and args[0] == "--remove-admin":
        admins = read_admins()
        if admins.pop(args[1], None) is None:
            sys.exit(f'No admin login for "{args[1]}".')
        write_json(ADMINS_FILE, admins)
        print(f'Removed admin login for "{args[1]}".')
        return
    if args == ["--list-admins"]:
        print("\n".join(sorted(read_admins())) or "No admin logins yet.")
        return
    if args:
        sys.exit(__doc__)

    if not read_admins():
        print('No admin logins yet. Add one with: python3 server.py --set-password "Chamber name"')
    threading.Thread(target=reset_loop, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), RequestHandler)
    print(f"Serving on http://localhost:{PORT}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped")


if __name__ == "__main__":
    main()
