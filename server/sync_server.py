"""Authenticated storage and incremental sync for the single-account Shixian site."""

import argparse
import base64
from contextlib import closing, contextmanager
from datetime import date as CalendarDate
import hashlib
import hmac
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
from threading import Condition
import time
from urllib.parse import parse_qs, urlsplit

if __package__:
    from .codex_access import Devices, ConnectorError
    from . import codex_records
    from .assistant_service import Assistant, AssistantError
    from .study_client import StudyClient, StudyError, study_cookie
    from .schedule_math import validate_focus
else:
    from codex_access import Devices, ConnectorError
    import codex_records
    from assistant_service import Assistant, AssistantError
    from study_client import StudyClient, StudyError, study_cookie
    from schedule_math import validate_focus


API = "/api/shixian/"
COOKIE = "__Secure-shixianSession"
SESSION_SECONDS = 30 * 24 * 60 * 60
MAX_SNAPSHOT = 64 * 1024 * 1024
CHANGE_HISTORY = 2048
EVENT_HEARTBEAT_SECONDS = 15
TABLES = ("threads", "entries", "links", "todos", "attachments", "schedules")
ID_TABLES = ("threads", "entries", "todos", "attachments", "schedules")


class RequestError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


def password_hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000).hex()


def valid_id(value):
    return type(value) is int and 0 < value < 2**53


def validate(snapshot):
    """Check record identities and relationships before replacing the stored snapshot."""
    if not isinstance(snapshot, dict) or snapshot.get("app") != "shixian" or snapshot.get("version") != 2:
        raise ValueError("format")
    snapshot.setdefault("schedules", [])
    for table in TABLES:
        if not isinstance(snapshot.get(table), list) or not all(isinstance(row, dict) for row in snapshot[table]):
            raise ValueError(table)

    ids = {}
    for table in ID_TABLES:
        rows = snapshot[table]
        if any(not valid_id(row.get("id")) or not isinstance(row.get("created_at"), str) for row in rows):
            raise ValueError(table)
        ids[table] = {row["id"] for row in rows}
        if len(ids[table]) != len(rows):
            raise ValueError(table)

    threads = {row["id"]: row for row in snapshot["threads"]}
    for row in threads.values():
        if not isinstance(row.get("title"), str) or row.get("status") not in ("active", "waiting", "done"):
            raise ValueError("thread")
        parent_id = row.get("parent_id")
        if parent_id is not None:
            if not valid_id(parent_id) or parent_id not in threads or threads[parent_id].get("parent_id") is not None:
                raise ValueError("parent")
    for row in snapshot["entries"]:
        if not isinstance(row.get("content"), str) or not isinstance(row.get("occurred_at"), str):
            raise ValueError("entry")
    for row in snapshot["todos"]:
        owner = row.get("thread_id")
        if owner is not None and (not valid_id(owner) or owner not in threads):
            raise ValueError("todo owner")
        if not isinstance(row.get("title"), str) or type(row.get("done")) is not bool:
            raise ValueError("todo")
    links = set()
    for row in snapshot["links"]:
        thread_id, entry_id = row.get("thread_id"), row.get("entry_id")
        pair = (thread_id, entry_id)
        if not valid_id(thread_id) or thread_id not in threads or not valid_id(entry_id) or entry_id not in ids["entries"] or pair in links:
            raise ValueError("link")
        links.add(pair)
    for row in snapshot["attachments"]:
        for key, table in (("thread_id", "threads"), ("entry_id", "entries")):
            owner = row.get(key)
            if owner is not None and (not valid_id(owner) or owner not in ids[table]):
                raise ValueError("attachment owner")
        if not isinstance(row.get("file_name"), str) or not isinstance(row.get("mime_type"), str):
            raise ValueError("attachment")
        if not row.get("missing") and not isinstance(row.get("data_base64"), str):
            raise ValueError("attachment data")
    dates = set()
    for schedule in snapshot["schedules"]:
        date = schedule.get("date")
        try:
            if not isinstance(date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
                raise ValueError()
            CalendarDate.fromisoformat(date)
        except (ValueError, TypeError):
            raise ValueError("schedule date") from None
        if date in dates or not isinstance(schedule.get("title"), str) or not schedule["title"].strip() or len(schedule["title"]) > 300:
            raise ValueError("schedule")
        dates.add(date)
        items = schedule.get("items")
        if 'overlap_reason' in schedule and (not isinstance(schedule['overlap_reason'], str) or len(schedule['overlap_reason']) > 1000):
            raise ValueError('schedule overlap reason')
        if 'overlap_approval' in schedule and (not isinstance(schedule['overlap_approval'], str) or not re.fullmatch(r'[a-f0-9]{64}', schedule['overlap_approval'])):
            raise ValueError('schedule overlap approval')
        if not isinstance(items, list) or len(items) > 100:
            raise ValueError("schedule items")
        for item in items:
            if (not isinstance(item, dict) or not isinstance(item.get("text"), str) or not item["text"].strip()
                    or len(item["text"]) > 2000 or not isinstance(item.get("time"), str)
                    or len(item["time"]) > 50 or type(item.get("done")) is not bool):
                raise ValueError("schedule item")
            if any(item.get(key) is not None and not valid_id(item[key]) for key in ("thread_id", "todo_id")):
                raise ValueError("schedule reference")
            validate_focus(item)
    sequences = snapshot.get("sequences")
    if not isinstance(sequences, dict) or any(table not in ID_TABLES or not valid_id(value) for table, value in sequences.items()):
        raise ValueError("sequences")


def row_key(table, row):
    return (row["thread_id"], row["entry_id"]) if table == "links" else row["id"]


def read_key(table, key):
    if table == "links":
        if isinstance(key, (list, tuple)) and len(key) == 2 and all(map(valid_id, key)):
            return tuple(key)
    elif valid_id(key):
        return key
    raise ValueError("row key")


def row_map(snapshot, table):
    return {row_key(table, row): row for row in snapshot.get(table, [])}


def merge_attachment(row, existing):
    if row.get("missing") is True:
        if "data_base64" in row:
            raise ValueError("missing attachment has bytes")
        return row
    if "data_base64" in row:
        encoded = row["data_base64"]
        if not isinstance(encoded, str) or type(row.get("size_bytes")) is not int:
            raise ValueError("attachment bytes")
        if len(base64.b64decode(encoded, validate=True)) != row["size_bytes"]:
            raise ValueError("attachment size")
        return row
    if existing is None or row.get("size_bytes") != existing.get("size_bytes"):
        raise ValueError("missing attachment bytes")
    if existing.get("missing"):
        return {**row, "missing": True}
    return {**row, "data_base64": existing["data_base64"]}


def apply_changes(snapshot, changes, sequences):
    if not isinstance(changes, dict) or not isinstance(sequences, dict):
        raise ValueError("changes")
    result = {**snapshot, "sequences": {**snapshot["sequences"], **sequences}}
    for table, patch in changes.items():
        if table not in TABLES or not isinstance(patch, dict):
            raise ValueError("change table")
        put, remove = patch.get("put"), patch.get("remove")
        if not isinstance(put, list) or not isinstance(remove, list):
            raise ValueError("change rows")
        rows = row_map(snapshot, table)
        seen = set()
        for key in remove:
            key = read_key(table, key)
            if key in seen:
                raise ValueError("duplicate row")
            seen.add(key)
            rows.pop(key, None)
        for row in put:
            if not isinstance(row, dict):
                raise ValueError("change row")
            key = read_key(table, row_key(table, row))
            if key in seen:
                raise ValueError("duplicate row")
            seen.add(key)
            rows[key] = merge_attachment(row, rows.get(key)) if table == "attachments" else row
        result[table] = list(rows.values())
    return result


def index_changes(previous, current):
    # The journal stores row keys, leaving file bytes only in the current snapshot.
    keys = {}
    files = []
    for table in TABLES:
        before, after = row_map(previous, table), row_map(current, table)
        changed = sorted(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))
        if changed:
            keys[table] = changed
        if table == "attachments":
            files = [key for key in changed
                     if before.get(key, {}).get("data_base64") != after.get(key, {}).get("data_base64")]
    return {"keys": keys, "files": files}


def collect_changes(snapshot, journal):
    keys = {table: set() for table in TABLES}
    files = set()
    for (body,) in journal:
        changes = json.loads(body)
        for table, changed in changes["keys"].items():
            keys[table].update(tuple(key) if table == "links" else key for key in changed)
        files.update(changes["files"])
    result = {}
    for table, changed in keys.items():
        if not changed:
            continue
        rows = row_map(snapshot, table)
        put, remove = [], []
        for key in sorted(changed):
            if key not in rows:
                remove.append(key)
                continue
            row = rows[key]
            if table == "attachments" and key not in files:
                row = {field: value for field, value in row.items() if field != "data_base64"}
            put.append(row)
        result[table] = {"put": put, "remove": remove}
    return result


class Store:
    def __init__(self, path):
        self.path = path
        self.revision_changed = Condition()
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS snapshot (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    revision INTEGER NOT NULL,
                    body TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    digest TEXT PRIMARY KEY,
                    expires INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS saved_requests (
                    id TEXT PRIMARY KEY,
                    revision INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS snapshot_changes (
                    revision INTEGER PRIMARY KEY,
                    body TEXT NOT NULL
                );
            """)
            empty = {"app": "shixian", "version": 2, "sequences": {}, **{table: [] for table in TABLES}}
            db.execute("INSERT OR IGNORE INTO snapshot VALUES (1, 0, ?)", (json.dumps(empty),))
            self.latest_revision, = db.execute("SELECT revision FROM snapshot WHERE id = 1").fetchone()

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            yield db

    def session(self, digest):
        with self.connect() as db:
            return bool(db.execute("SELECT 1 FROM sessions WHERE digest = ? AND expires > ?", (digest, int(time.time()))).fetchone())

    def issue_session(self, current):
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE expires <= ? OR digest = ?", (now, current))
            db.execute("INSERT INTO sessions VALUES (?, ?)", (digest_token(token), now + SESSION_SECONDS))
        return token

    def close_session(self, digest):
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE digest = ?", (digest,))

    def wait_for_revision(self, previous):
        with self.revision_changed:
            self.revision_changed.wait_for(lambda: self.latest_revision != previous, timeout=EVENT_HEARTBEAT_SECONDS)
            return self.latest_revision

    def read(self, etag, since):
        # A poll that finds no changes does not read or return the records and attachments.
        with self.connect() as db:
            db.execute("BEGIN")
            revision, = db.execute("SELECT revision FROM snapshot WHERE id = 1").fetchone()
            if etag == f'"{revision}"' or since == revision:
                return revision, None
            body, = db.execute("SELECT body FROM snapshot WHERE id = 1").fetchone()
            journal = []
            if since is not None and 0 < revision - since <= CHANGE_HISTORY:
                journal = db.execute("SELECT body FROM snapshot_changes WHERE revision > ? AND revision <= ?",
                                     (since, revision)).fetchall()
        snapshot = json.loads(body)
        snapshot.setdefault("schedules", [])
        if journal and len(journal) == revision - since:
            return revision, {"changes": collect_changes(snapshot, journal), "sequences": snapshot["sequences"]}
        return revision, {"snapshot": snapshot}

    def save(self, base, request_id, update):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            saved = db.execute("SELECT revision FROM saved_requests WHERE id = ?", (request_id,)).fetchone()
            if saved:
                if base + 1 != saved[0]:
                    raise RequestError(409, "conflict")
                return saved[0]
            current, = db.execute("SELECT revision FROM snapshot WHERE id = 1").fetchone()
            if base != current:
                raise RequestError(409, "conflict")
            raw, = db.execute("SELECT body FROM snapshot WHERE id = 1").fetchone()
            previous = json.loads(raw)
            try:
                snapshot = update(previous)
                validate(snapshot)
                body = json.dumps(snapshot, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
                size = len(body.encode("utf-8"))
            except (ValueError, TypeError, KeyError, RecursionError):
                raise RequestError(400, "invalid_records") from None
            if size > MAX_SNAPSHOT:
                raise RequestError(413, "too_large")
            revision = current + 1
            db.execute("UPDATE snapshot SET revision = ?, body = ? WHERE id = 1", (revision, body))
            journal = json.dumps(index_changes(previous, snapshot), separators=(",", ":"))
            db.execute("INSERT INTO snapshot_changes VALUES (?, ?)", (revision, journal))
            db.execute("DELETE FROM snapshot_changes WHERE revision <= ?", (revision - CHANGE_HISTORY,))
            db.execute("INSERT INTO saved_requests VALUES (?, ?)", (request_id, revision))
            if revision % 256 == 0:
                db.execute("DELETE FROM saved_requests WHERE revision < ?", (revision - 2000,))
        # Notify only after SQLite commits. Concurrent writers can finish notifying out of order.
        with self.revision_changed:
            if revision > self.latest_revision:
                self.latest_revision = revision
                self.revision_changed.notify_all()
        return revision


def digest_token(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


class Handler(BaseHTTPRequestHandler):
    sticker_dir = Path(__file__).parent / 'stickers'
    server_version = "Shixian"
    sys_version = ""
    timeout = 20

    def log_message(self, _format, *_args):
        pass

    def reply(self, status, body=None, **headers):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else b""
        self.send_response(status)
        if body is not None:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        if status not in (HTTPStatus.NO_CONTENT, HTTPStatus.NOT_MODIFIED):
            self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "private, no-store")
        for cookie in getattr(self, '_auth_cookies', []):
            self.send_header('Set-Cookie', cookie)
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        if raw and self.command != "HEAD":
            self.wfile.write(raw)

    def json_body(self, limit):
        if self.headers.get_content_type() != "application/json":
            raise RequestError(415, "json_required")
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise RequestError(400, "invalid_body") from None
        if size < 1 or size > limit:
            raise RequestError(413 if size > limit else 400, "invalid_body")
        try:
            value = json.loads(self.rfile.read(size))
        except (ValueError, UnicodeError, RecursionError):
            raise RequestError(400, "invalid_body") from None
        if not isinstance(value, dict):
            raise RequestError(400, "invalid_body")
        return value

    def cookie_digest(self):
        try:
            cookies = SimpleCookie(self.headers.get("Cookie", ""))
            token = cookies[COOKIE].value if COOKIE in cookies else ""
        except CookieError:
            return ""
        return digest_token(token) if re.fullmatch(r"[A-Za-z0-9_-]{43}", token) else ""

    def require_session(self):
        study = getattr(self.server, 'study', None)
        cookie = getattr(self, '_study_cookie', '') or study_cookie(self.headers.get('Cookie', ''))
        if study and cookie:
            identity = study.identity(cookie)
            if identity['authenticated']:
                if not identity['linked']:
                    raise RequestError(401, 'sign_in')
                self._study_cookie = cookie
                return ('study', cookie)
        digest = self.cookie_digest()
        if not digest or not self.server.store.session(digest):
            raise RequestError(401, "sign_in")
        if study:
            self.accept_study_session(study.link())
            self.server.store.close_session(digest)
            return ('study', self._study_cookie)
        return digest

    def accept_study_session(self, result):
        self._auth_cookies.extend(result.get('cookies', []))
        self._auth_cookies.append(self.session_cookie('', 0))
        self._study_cookie = next((study_cookie(cookie) for cookie in result.get('cookies', []) if study_cookie(cookie)), '')

    def stream_revisions(self, digest):
        store = self.server.store
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Accel-Buffering", "no")
        for cookie in self._auth_cookies:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(b"retry: 1000\n\n")
        revision = None
        while True:
            revision = store.wait_for_revision(revision)
            try:
                active = (self.server.study.identity(digest[1])['linked'] if isinstance(digest, tuple)
                          else store.session(digest))
                if not active:
                    return
            except (sqlite3.Error, StudyError):
                self.log_error("could not recheck event stream session")
                return
            self.wfile.write(f"data: {revision}\n\n".encode("ascii"))
            self.wfile.flush()

    def login(self):
        credentials = self.json_body(2048)
        username, password = credentials.get("username"), credentials.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or len(password) > 256:
            raise RequestError(401, "bad_credentials")
        account = self.server.account
        try:
            name_ok = hmac.compare_digest(username.encode("utf-8"), account["username"].encode("utf-8"))
            hash_ok = hmac.compare_digest(password_hash(password, bytes.fromhex(account["salt"])), account["hash"])
        except UnicodeError:
            raise RequestError(401, "bad_credentials") from None
        if not (name_ok and hash_ok):
            raise RequestError(401, "bad_credentials")
        if getattr(self.server, 'study', None):
            self.accept_study_session(self.server.study.link())
            self.server.store.close_session(self.cookie_digest())
            self.reply(204)
            return
        token = self.server.store.issue_session(self.cookie_digest())
        self.reply(204, Set_Cookie=self.session_cookie(token, SESSION_SECONDS))

    @staticmethod
    def session_cookie(token, seconds):
        return f"{COOKIE}={token}; Path={API}; Max-Age={seconds}; Secure; HttpOnly; SameSite=Strict"

    def dispatch(self):
        url = urlsplit(self.path)
        path = url.path
        if self.command != "GET" and self.headers.get("Origin") != self.server.origin:
            raise RequestError(403, "wrong_origin")
        if path.startswith(API + "codex/"):
            self.codex_request(path[len(API + "codex/"):])
            return
        if path == API + "session":
            if self.command == "POST":
                self.login()
            elif self.command == "DELETE":
                self.server.store.close_session(self.cookie_digest())
                study = getattr(self.server, 'study', None)
                cookie = study_cookie(self.headers.get('Cookie', ''))
                if study and cookie:
                    try:
                        result = study.api('POST', '/api/auth/logout', cookie)
                        self._auth_cookies.extend(result.get('cookies', []))
                    except StudyError as error:
                        if error.status != 401:
                            raise
                    self._auth_cookies.append('__Host-pku_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax')
                self.reply(204, Set_Cookie=self.session_cookie("", 0))
            elif self.command == "GET":
                self.require_session()
                self.reply(204)
            else:
                raise RequestError(405, "method")
            return
        if path.startswith(API + 'study/'):
            self.study_request(path[len(API + 'study/'):], url.query)
            return
        if path == API + "events":
            if self.command != "GET":
                raise RequestError(405, "method")
            self.stream_revisions(self.require_session())
            return
        if path.startswith(API + 'assistant/stickers/'):
            self.require_session()
            if self.command != 'GET':
                raise RequestError(405, 'method')
            name = path[len(API + 'assistant/stickers/'):]
            if not re.fullmatch(r'[a-z][a-z0-9_-]{0,31}\.(png|jpg|webp)', name):
                raise RequestError(404, 'not_found')
            sticker = self.sticker_dir / name
            if not sticker.is_file() or sticker.is_symlink():
                raise RequestError(404, 'not_found')
            data = sticker.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', {'.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp'}[sticker.suffix])
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            for cookie in getattr(self, '_auth_cookies', []):
                self.send_header('Set-Cookie', cookie)
            self.end_headers()
            self.wfile.write(data)
            return
        if path == API + "assistant":
            self.require_session()
            if self.command == "GET":
                self.reply(200, self.server.assistant.public_settings())
            elif self.command == "PUT":
                self.reply(200, self.server.assistant.configure(self.json_body(4096)))
            elif self.command == "POST":
                self.assistant_chat(self.json_body(2 * 1024 * 1024))
            else:
                raise RequestError(405, "method")
            return
        if path != API + "snapshot":
            raise RequestError(404, "not_found")
        self.require_session()
        if self.command == "GET":
            query = parse_qs(url.query, keep_blank_values=True)
            since = None
            if "since" in query:
                values = query["since"]
                if len(values) != 1 or not re.fullmatch(r"[0-9]{1,16}", values[0]) or int(values[0]) >= 2**53:
                    raise RequestError(400, "invalid_revision")
                since = int(values[0])
            revision, data = self.server.store.read(self.headers.get("If-None-Match"), since)
            if data is None:
                self.reply(304, ETag=f'"{revision}"')
            else:
                self.reply(200, {"revision": revision, **data}, ETag=f'"{revision}"')
        elif self.command in ("PUT", "PATCH"):
            request = self.json_body(MAX_SNAPSHOT)
            base, request_id = request.get("revision"), request.get("requestId")
            if type(base) is not int or not 0 <= base < 2**53 or not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{20,80}", request_id):
                raise RequestError(400, "invalid_revision")

            def update(snapshot):
                if self.command == "PUT":
                    replacement = request.get("snapshot")
                    if isinstance(replacement, dict) and "schedules" not in replacement:
                        replacement = {**replacement, "schedules": snapshot.get("schedules", [])}
                        if "schedules" in snapshot.get("sequences", {}):
                            replacement["sequences"] = {**replacement.get("sequences", {}),
                                                        "schedules": snapshot["sequences"]["schedules"]}
                    return replacement
                result = apply_changes(snapshot, request.get("changes"), request.get("sequences", {}))
                validate(result)
                study = getattr(self.server, 'study', None)
                if study:
                    study.validate_changes(self._study_cookie, snapshot, result)
                return result

            revision = self.server.store.save(base, request_id, update)
            self.reply(200, {"revision": revision})
        else:
            raise RequestError(405, "method")

    def codex_request(self, route):
        devices = self.server.devices
        if route == 'pair' and self.command == 'POST':
            self.json_body(1024)
            self.reply(200, devices.start())
            return
        if route == 'devices':
            self.require_session()
            if self.command == 'GET':
                self.reply(200, {'devices': devices.list()})
                return
            if self.command == 'POST':
                body = self.json_body(1024)
                devices.approve(body.get('code'), body.get('mode'))
                self.reply(204)
                return
            if self.command == 'DELETE':
                devices.revoke(self.json_body(1024).get('id'))
                self.reply(204)
                return
        if route != 'tool' or self.command != 'POST':
            raise RequestError(404, 'not_found')

        auth = self.headers.get('Authorization', '')
        mode = devices.require(auth)
        body = self.json_body(128 * 1024)
        action, args = body.get('action'), body.get('args', {})
        if not isinstance(args, dict) or not isinstance(action, str):
            raise RequestError(400, '参数不正确。')
        store = self.server.store
        if action == 'status':
            self.reply(200, {'mode': mode, 'revision': store.latest_revision})
            return
        if action == 'list':
            revision, data = store.read(None, None)
            result = codex_records.query(data['snapshot'], args)
            self.reply(200, {'revision': revision, **result})
            return

        devices.require(auth, write=True)
        base, request_id = body.get('revision'), body.get('requestId')
        if type(base) is not int or not 0 <= base < 2**53 or not isinstance(request_id, str) or not re.fullmatch('[a-f0-9]{32}', request_id):
            raise RequestError(400, '写入需要记录版本和请求编号。')
        result = {}

        def update(previous):
            snapshot, row = codex_records.edit(previous, action, args)
            validate(snapshot)
            study = getattr(self.server, 'study', None)
            if study and action in ('add_slot', 'update_slot') and ('time' in args or 'text' in args):
                study.check_device_schedule(previous, snapshot)
            devices.require(auth, write=True)
            result['record'] = row
            return snapshot

        revision = store.save(base, 'codex_' + request_id, update)
        self.reply(200, {'revision': revision, 'already_saved': not result, **result})

    def assistant_chat(self, request):
        revision, data = self.server.store.read(None, None)
        study = getattr(self.server, 'study', None)
        calendar = study.calendar(self._study_cookie) if study else None
        if calendar:
            calendar = {**calendar, 'course_count': len(calendar['courses']), 'event_count': len(calendar['events']),
                        'courses': calendar['courses'][:100], 'events': calendar['events'][:200]}
        events = iter(self.server.assistant.stream(request.get("messages"), data["snapshot"], revision,
                                                 final_only=request.get("final_only") is True, study_calendar=calendar))
        first = next(events)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Accel-Buffering", "no")
        for cookie in self._auth_cookies:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()

        def send(event):
            self.wfile.write((json.dumps(event, ensure_ascii=False) + "\n").encode("utf-8"))
            self.wfile.flush()

        try:
            send(first)
            for event in events:
                send(event)
        except AssistantError as error:
            send({"error": error.code})
        finally:
            events.close()

    def study_request(self, path, query):
        self.require_session()
        study = getattr(self.server, 'study', None)
        if not study:
            if path == 'session' and self.command == 'GET':
                self.reply(200, {'connected': False})
                return
            raise StudyError(503, '尚未连接自习平台。')
        if path == 'session' and self.command == 'GET':
            self.reply(200, {'connected': True, 'username': study.config['owner'], 'url': study.config.get('origin', 'https://39.96.206.228') + '/my/'})
        elif path == 'calendar' and self.command == 'GET':
            args = parse_qs(query)
            self.reply(200, study.calendar(self._study_cookie, args.get('start', [None])[0], args.get('end', [None])[0]))
        elif path == 'classrooms' and self.command == 'POST':
            self.reply(200, study.classrooms(self._study_cookie, self.json_body(8 * 1024)))
        elif path == 'check-schedule' and self.command == 'POST':
            draft = self.json_body(128 * 1024)
            if (not isinstance(draft.get('date'), str) or not isinstance(draft.get('items'), list)
                    or len(draft['items']) > 100 or not all(isinstance(item, dict) and isinstance(item.get('time'), str) and len(item['time']) <= 50
                        and isinstance(item.get('text', ''), str) and len(item.get('text', '')) <= 2000 for item in draft['items'])
                    or not isinstance(draft.get('overlap_reason', ''), str) or len(draft.get('overlap_reason', '')) > 1000):
                raise RequestError(400, '安排表格式不正确。')
            self.reply(200, study.check_schedule(self._study_cookie, draft))
        elif path == 'courses' or re.fullmatch(r'courses/[a-f0-9]{32}', path):
            body = None if self.command == 'GET' else self.json_body(32 * 1024)
            result = study.api(self.command, '/api/me/' + path, self._study_cookie, body)
            self.reply(result['status'], result['body'])
        else:
            raise RequestError(404, 'not_found')

    def handle_request(self):
        self._auth_cookies = []
        self._study_cookie = ''
        try:
            self.dispatch()
        except (RequestError, ConnectorError, AssistantError, StudyError) as error:
            self.reply(error.status, {"error": error.code})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except sqlite3.Error:
            self.log_error("database temporarily unavailable")
            self.reply(503, {"error": "storage"})

    do_GET = do_PUT = do_PATCH = do_POST = do_DELETE = handle_request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--database", type=Path)
    parser.add_argument("--account", type=Path)
    parser.add_argument("--assistant-config", type=Path)
    parser.add_argument("--study-config", type=Path)
    options = parser.parse_args()
    database = options.database or Path(os.environ["STATE_DIRECTORY"]) / "records.sqlite3"
    account = options.account or Path(os.environ["CREDENTIALS_DIRECTORY"]) / "account"
    with ThreadingHTTPServer(("127.0.0.1", options.port), Handler) as server:
        server.origin = options.origin
        server.account = json.loads(account.read_text(encoding="utf-8"))
        study_config = options.study_config or (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'study' if os.environ.get('CREDENTIALS_DIRECTORY') else None)
        server.study = StudyClient(json.loads(study_config.read_text())) if study_config and study_config.exists() else None
        if server.study and server.study.config['owner'].casefold() != server.account['username'].casefold():
            raise ValueError('Linked study identity must match the Shixian owner')
        server.store = Store(database)
        server.devices = Devices(database.parent / 'codex-devices.json')
        server.assistant = Assistant(options.assistant_config or database.parent / "assistant.json")
        server.serve_forever()


if __name__ == "__main__":
    main()
