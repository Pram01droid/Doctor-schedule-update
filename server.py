"""
Doctor Management System - server

Serves the website, handles admin login, and saves changes back to output.json,
which acts as the database. Also resets every doctor's weekavailability to
defaultavailability each Sunday at 23:55 (India time).

It runs two ways, with the same code:
- On this computer:   python3 server.py        then open http://localhost:8000
- On PythonAnywhere:  as a WSGI web app ("application" below); see README.md

Admin passwords are stored only as salted hashes in admins.json (kept out of git).
Make a one-time invite code for a chamber; its person registers on the site with it
and chooses their own password (also works as a password reset):
    python3 server.py --invite "Modern, Jangipara"
List open invites (chamber and expiry, never the codes):
    python3 server.py --list-invites
Cancel a chamber's open invites:
    python3 server.py --cancel-invites "Modern, Jangipara"
Set or change a chamber's password yourself (you will be asked to type it):
    python3 server.py --set-password "Modern, Jangipara"
Remove a chamber's admin login:
    python3 server.py --remove-admin "Modern, Jangipara"
List chambers that have an admin login:
    python3 server.py --list-admins

Settings (environment variables, all optional):
    DATA_DIR   folder for output.json, admins.json, sessions and backups
               (default: this folder). On first run an empty DATA_DIR gets a
               copy of this folder's output.json.
    TIMEZONE   time zone for the Sunday 23:55 reset (default: Asia/Kolkata)
    HOST, PORT address for "python3 server.py" (default: 127.0.0.1 and 8000)
"""

import getpass
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import shutil
import sys
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import fcntl  # Linux and macOS: lets several server processes share the files safely
except ImportError:
    fcntl = None

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:
    ZoneInfo = None

HOST = os.environ.get("HOST", "127.0.0.1")  # local only unless told otherwise
PORT = int(os.environ.get("PORT", "8000"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.abspath(os.path.expanduser(os.environ.get("DATA_DIR", BASE_DIR)))
SEED_FILE = os.path.join(BASE_DIR, "output.json")
DATA_FILE = os.path.join(DATA_DIR, "output.json")
ADMINS_FILE = os.environ.get("ADMINS_FILE", os.path.join(DATA_DIR, "admins.json"))
SESSIONS_FILE = os.path.join(DATA_DIR, "sessions.json")
INVITES_FILE = os.path.join(DATA_DIR, "invites.json")
LOCK_FILE = os.path.join(DATA_DIR, ".lock")
BACKUP_DIR = os.path.join(DATA_DIR, "backups")
TIMEZONE = os.environ.get("TIMEZONE", "Asia/Kolkata")

RESET_CHECK_SECONDS = 30
SESSION_HOURS = 8
HASH_ITERATIONS = 200_000
FAILED_LOGIN_DELAY_SECONDS = 1  # slows down password guessing
MIN_PASSWORD_LENGTH = 8
INVITE_DAYS = 7
INVITE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"  # no 0/O, 1/I/L: easy to read out
BACKUPS_KEPT = 30               # one copy of output.json per day of changes
MAX_BODY_BYTES = 2_000_000

# Only these files are served; everything else (admins.json, server.py, ...) is not
PUBLIC_FILES = {"/": "index.html", "/index.html": "index.html", "/script.js": "script.js",
                "/styles.css": "styles.css", "/output.json": "output.json"}

_thread_lock = threading.Lock()


# ---------- Files ----------

@contextmanager
def locked():
    """One writer at a time, across threads and (where supported) across processes."""
    with _thread_lock:
        if fcntl is None:
            yield
            return
        with open(LOCK_FILE, "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, data, private=False):
    """Write to a temp file first, then swap it in, so a crash never leaves half a file.
    private=True makes the file readable by this user only."""
    temp_file = path + ".tmp"
    mode = 0o600 if private else 0o644
    fd = os.open(temp_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    if private and os.name == "posix":
        os.chmod(temp_file, 0o600)
    os.replace(temp_file, path)


def prepare_data_dir():
    """Create DATA_DIR and give it a starting output.json the first time."""
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(DATA_FILE):
        shutil.copyfile(SEED_FILE, DATA_FILE)
        print(f"Created {DATA_FILE} from {SEED_FILE}")


def read_data():
    return read_json(DATA_FILE)


def backup_data():
    """Before the first change of each day, keep a copy of output.json."""
    os.makedirs(BACKUP_DIR, exist_ok=True)
    target = os.path.join(BACKUP_DIR, f"output-{date.today().isoformat()}.json")
    if os.path.exists(target) or not os.path.exists(DATA_FILE):
        return
    shutil.copyfile(DATA_FILE, target)
    old = sorted(f for f in os.listdir(BACKUP_DIR) if f.startswith("output-") and f.endswith(".json"))
    for name in old[:-BACKUPS_KEPT]:
        os.remove(os.path.join(BACKUP_DIR, name))


def write_data(data):
    """Call inside locked()."""
    backup_data()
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
    salt = secrets.token_bytes(16)
    record = {"salt": salt.hex(), "hash": hash_password(password, salt, HASH_ITERATIONS),
              "iterations": HASH_ITERATIONS}
    with locked():
        admins = read_admins()
        admins[chamber] = record
        write_json(ADMINS_FILE, admins, private=True)
    end_chamber_sessions(chamber)  # a new password logs out old sessions


def remove_admin(chamber):
    with locked():
        admins = read_admins()
        if admins.pop(chamber, None) is None:
            return False
        write_json(ADMINS_FILE, admins, private=True)
    end_chamber_sessions(chamber)
    return True


# ---------- Invite codes ----------
# A code lets one person register as the admin of one chamber, once, within
# INVITE_DAYS. Only a hash of each code is stored, so invites.json reveals no codes.

def normalize_code(code):
    return "".join(ch for ch in code.upper() if ch.isalnum())


def code_key(code):
    return hashlib.sha256(normalize_code(code).encode("utf-8")).hexdigest()


def read_live_invites():
    """{code hash: {"chamber": ..., "expires": unix time}}, without expired ones."""
    if not os.path.exists(INVITES_FILE):
        return {}
    now = time.time()
    return {k: i for k, i in read_json(INVITES_FILE).items() if i.get("expires", 0) > now}


def create_invite(chamber):
    """Returns a new code such as RCC-7KQ4-M2XP."""
    raw = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(8))
    code = f"RCC-{raw[:4]}-{raw[4:]}"
    with locked():
        invites = read_live_invites()
        invites[code_key(code)] = {"chamber": chamber, "expires": time.time() + INVITE_DAYS * 86400}
        write_json(INVITES_FILE, invites, private=True)
    return code


def cancel_invites(chamber):
    """Removes a chamber's open invites; returns how many there were."""
    with locked():
        invites = read_live_invites()
        kept = {k: i for k, i in invites.items() if i["chamber"] != chamber}
        write_json(INVITES_FILE, kept, private=True)
    return len(invites) - len(kept)


def use_invite(chamber, code, password):
    """If the code is open and for this chamber: set the password, close the
    chamber's invites and return True."""
    salt = secrets.token_bytes(16)
    record = {"salt": salt.hex(), "hash": hash_password(password, salt, HASH_ITERATIONS),
              "iterations": HASH_ITERATIONS}
    with locked():
        invites = read_live_invites()
        invite = invites.get(code_key(code))
        if not invite or not hmac.compare_digest(invite["chamber"], chamber):
            return False
        admins = read_admins()
        admins[chamber] = record
        write_json(ADMINS_FILE, admins, private=True)
        write_json(INVITES_FILE, {k: i for k, i in invites.items() if i["chamber"] != chamber}, private=True)
    end_chamber_sessions(chamber)  # a new password logs out old sessions
    return True


# ---------- Sessions ----------
# Kept in sessions.json (not in memory) so logins survive a server restart and work
# when the host runs more than one server process. Only a hash of each token is stored.

def token_key(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def read_live_sessions():
    """{token hash: {"chamber": ..., "expires": unix time}}, without expired ones."""
    if not os.path.exists(SESSIONS_FILE):
        return {}
    try:
        sessions = read_json(SESSIONS_FILE)
    except (ValueError, OSError):
        return {}
    now = time.time()
    return {k: s for k, s in sessions.items() if s.get("expires", 0) > now}


def create_session(chamber):
    token = secrets.token_urlsafe(32)
    with locked():
        sessions = read_live_sessions()
        sessions[token_key(token)] = {"chamber": chamber, "expires": time.time() + SESSION_HOURS * 3600}
        write_json(SESSIONS_FILE, sessions, private=True)
    return token


def session_chamber(token):
    """The chamber a valid token belongs to, or None."""
    if not token:
        return None
    session = read_live_sessions().get(token_key(token))
    if not session or session["chamber"] not in read_admins():
        return None
    return session["chamber"]


def end_session(token):
    if not token:
        return
    with locked():
        sessions = read_live_sessions()
        if sessions.pop(token_key(token), None) is not None:
            write_json(SESSIONS_FILE, sessions, private=True)


def end_chamber_sessions(chamber):
    with locked():
        sessions = read_live_sessions()
        kept = {k: s for k, s in sessions.items() if s["chamber"] != chamber}
        if len(kept) != len(sessions):
            write_json(SESSIONS_FILE, kept, private=True)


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

def local_now():
    """Current time in TIMEZONE (hosting servers usually run on UTC)."""
    if ZoneInfo is not None:
        try:
            return datetime.now(ZoneInfo(TIMEZONE)).replace(tzinfo=None)
        except ZoneInfoNotFoundError:
            pass
    return datetime.now()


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
    now = local_now()
    boundary = last_reset_boundary(now)
    with locked():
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


_last_reset_check = 0.0


def reset_if_due_now_and_then():
    """Checked on requests (at most every RESET_CHECK_SECONDS), so the reset also
    happens on hosts that do not allow a background thread."""
    global _last_reset_check
    if time.monotonic() - _last_reset_check < RESET_CHECK_SECONDS:
        return
    _last_reset_check = time.monotonic()
    try:
        reset_availability_if_due()
    except Exception as error:  # never break a page load over this
        print("Reset check failed:", error)


def reset_loop():
    while True:
        reset_if_due_now_and_then()
        time.sleep(RESET_CHECK_SECONDS)


# ---------- Requests (shared by both ways of running) ----------

COMMON_HEADERS = [
    ("Cache-Control", "no-store"),          # always fetch fresh files and data
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "same-origin"),
]


def json_response(status, body):
    return status, [("Content-Type", "application/json")], json.dumps(body).encode("utf-8")


def file_response(name):
    path = DATA_FILE if name == "output.json" else os.path.join(BASE_DIR, name)
    with open(path, "rb") as f:
        content = f.read()
    content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
    if content_type.startswith("text/") or content_type in ("application/javascript", "application/json"):
        content_type += "; charset=utf-8"
    return 200, [("Content-Type", content_type)], content


def bearer_token(authorization):
    return authorization[len("Bearer "):] if authorization.startswith("Bearer ") else ""


def handle_login(payload, token):
    chamber = payload.get("chamber") if isinstance(payload, dict) else None
    password = payload.get("password") if isinstance(payload, dict) else None
    if not isinstance(chamber, str) or not isinstance(password, str) or not check_password(chamber, password):
        time.sleep(FAILED_LOGIN_DELAY_SECONDS)
        return json_response(401, {"error": "Invalid credentials"})
    return json_response(200, {"token": create_session(chamber), "chamber": chamber})


def handle_register(payload, token):
    fields = payload if isinstance(payload, dict) else {}
    chamber, code, password = fields.get("chamber"), fields.get("code"), fields.get("password")
    if not all(isinstance(v, str) for v in (chamber, code, password)):
        return json_response(400, {"error": "Chamber, invite code and password are needed"})
    if len(password) < MIN_PASSWORD_LENGTH:
        return json_response(400, {"error": f"Password must be at least {MIN_PASSWORD_LENGTH} characters"})
    if not use_invite(chamber, code, password):
        time.sleep(FAILED_LOGIN_DELAY_SECONDS)  # slows down code guessing
        return json_response(403, {"error": "This invite code is wrong, used or expired, "
                                            "or is for a different chamber"})
    return json_response(200, {"token": create_session(chamber), "chamber": chamber})


def handle_logout(payload, token):
    end_session(token)
    return json_response(200, {"ok": True})


def handle_save(payload, token):
    chamber = session_chamber(token)
    if not chamber:
        return json_response(401, {"error": "Please log in again"})
    if not is_valid_payload(payload):
        return json_response(400, {"error": "Expected doctors and chambers lists"})

    with locked():
        current = read_data()
        problem = find_save_problem(current, payload, chamber)
        if problem == "outdated":
            return json_response(409, {"error": "The doctor list changed since this page loaded. "
                                                "It has been reloaded; please make the change again."})
        if problem:
            return json_response(403, {"error": problem})
        current["doctors"] = payload["doctors"]  # lastReset and chambers are kept
        write_data(current)
    return json_response(200, {"ok": True})


POST_ROUTES = {"/api/login": handle_login, "/api/register": handle_register,
               "/api/logout": handle_logout, "/api/save": handle_save}


def handle_request(method, path, authorization, body):
    """Returns (status, headers, body bytes)."""
    path = path.split("?", 1)[0]
    reset_if_due_now_and_then()

    if method == "GET":
        if path == "/api/admin-chambers":
            # Chamber names only, for the login list; never passwords
            return json_response(200, {"chambers": sorted(read_admins())})
        if path in PUBLIC_FILES:
            return file_response(PUBLIC_FILES[path])
        return json_response(404, {"error": "Not found"})

    if method == "POST":
        handler = POST_ROUTES.get(path)
        if not handler:
            return json_response(404, {"error": "Not found"})
        try:
            payload = json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return json_response(400, {"error": "Invalid JSON"})
        return handler(payload, bearer_token(authorization))

    status, headers, content = json_response(405, {"error": "Method not allowed"})
    return status, headers + [("Allow", "GET, POST")], content


def run_request(method, path, authorization, content_length, read_body):
    """Size check, then handle_request, with the common headers added."""
    try:
        length = int(content_length or 0)
    except ValueError:
        length = -1
    if length < 0 or length > MAX_BODY_BYTES:
        status, headers, content = json_response(413, {"error": "Request too large"})
    else:
        body = read_body(length) if length else b""
        try:
            status, headers, content = handle_request(method, path, authorization or "", body)
        except Exception as error:
            print("Request failed:", method, path, repr(error))
            status, headers, content = json_response(500, {"error": "Server error"})
    headers = headers + COMMON_HEADERS + [("Content-Length", str(len(content)))]
    return status, headers, content


# ---------- Way 1: WSGI (PythonAnywhere and other hosts) ----------

_prepared = False


def application(environ, start_response):
    global _prepared
    if not _prepared:
        prepare_data_dir()
        _prepared = True
    status, headers, content = run_request(
        environ.get("REQUEST_METHOD", "GET"),
        environ.get("PATH_INFO") or "/",
        environ.get("HTTP_AUTHORIZATION", ""),
        environ.get("CONTENT_LENGTH"),
        environ["wsgi.input"].read,
    )
    start_response(f"{status} {HTTPStatus(status).phrase}", headers)
    return [content]


# ---------- Way 2: built-in server (this computer) ----------

class RequestHandler(BaseHTTPRequestHandler):
    def respond(self):
        status, headers, content = run_request(
            self.command, self.path, self.headers.get("Authorization", ""),
            self.headers.get("Content-Length"), self.rfile.read,
        )
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(content)

    do_GET = do_POST = do_HEAD = do_PUT = do_DELETE = respond


# ---------- Command line ----------

def loose(name):
    return " ".join(name.lower().split())


def find_chamber(typed, names=None):
    """The exact chamber name for what was typed, ignoring case and extra spaces
    (some names in the data end with a space). Exits with the list if none matches."""
    names = [c["name"] for c in read_data()["chambers"]] if names is None else list(names)
    matches = [n for n in names if loose(n) == loose(typed)]
    if len(matches) != 1:
        listed = "\n  ".join(sorted(names)) or "(none)"
        sys.exit(f'"{typed}" does not match one chamber. Chambers:\n  {listed}')
    return matches[0]


def command_set_password(typed):
    chamber = find_chamber(typed)
    password = getpass.getpass(f'New password for "{chamber}": ')
    if len(password) < MIN_PASSWORD_LENGTH:
        sys.exit(f"Password must be at least {MIN_PASSWORD_LENGTH} characters.")
    if password != getpass.getpass("Type it again: "):
        sys.exit("Passwords did not match.")
    set_password(chamber, password)
    print(f'Password saved for "{chamber}" in {ADMINS_FILE}.')


def main():
    args = sys.argv[1:]
    prepare_data_dir()
    if len(args) == 2 and args[0] == "--set-password":
        command_set_password(args[1])
        return
    if len(args) == 2 and args[0] == "--remove-admin":
        chamber = find_chamber(args[1], read_admins())
        remove_admin(chamber)
        print(f'Removed admin login for "{chamber}".')
        return
    if len(args) == 2 and args[0] == "--invite":
        chamber = find_chamber(args[1])
        code = create_invite(chamber)
        print(f'Invite code for "{chamber}": {code}')
        print(f"Valid once, for {INVITE_DAYS} days. On the site: Admin Login -> Register with an invite code.")
        if chamber in read_admins():
            print("This chamber already has a login; registering will replace its password.")
        return
    if args == ["--list-invites"]:
        invites = sorted(read_live_invites().values(), key=lambda i: i["chamber"])
        for invite in invites:
            print(f'{invite["chamber"]}  (expires {datetime.fromtimestamp(invite["expires"]):%d %b %Y %H:%M})')
        print("" if invites else "No open invites.", end="")
        return
    if len(args) == 2 and args[0] == "--cancel-invites":
        chamber = find_chamber(args[1])
        print(f'Cancelled {cancel_invites(chamber)} invite(s) for "{chamber}".')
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
