"""Authenticated snapshot storage for the single-account Shixian site."""

import argparse
from contextlib import closing, contextmanager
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
import time
from urllib.parse import urlsplit


API = "/api/shixian/"
COOKIE = "__Secure-shixianSession"
SESSION_SECONDS = 30 * 24 * 60 * 60
MAX_SNAPSHOT = 64 * 1024 * 1024
TABLES = ("threads", "entries", "links", "todos", "attachments")
ID_TABLES = ("threads", "entries", "todos", "attachments")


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
    sequences = snapshot.get("sequences")
    if not isinstance(sequences, dict) or any(table not in ID_TABLES or not valid_id(value) for table, value in sequences.items()):
        raise ValueError("sequences")


class Store:
    def __init__(self, path):
        self.path = path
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
            """)
            empty = {"app": "shixian", "version": 2, "sequences": {}, **{table: [] for table in TABLES}}
            db.execute("INSERT OR IGNORE INTO snapshot VALUES (1, 0, ?)", (json.dumps(empty),))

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

    def read(self, etag):
        # A poll that finds no changes does not read or return the records and attachments.
        with self.connect() as db:
            db.execute("BEGIN")
            revision, = db.execute("SELECT revision FROM snapshot WHERE id = 1").fetchone()
            if etag == f'"{revision}"':
                return revision, None
            body, = db.execute("SELECT body FROM snapshot WHERE id = 1").fetchone()
        return revision, body

    def save(self, base, request_id, body):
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
            revision = current + 1
            db.execute("UPDATE snapshot SET revision = ?, body = ? WHERE id = 1", (revision, body))
            db.execute("INSERT INTO saved_requests VALUES (?, ?)", (request_id, revision))
            if revision % 256 == 0:
                db.execute("DELETE FROM saved_requests WHERE revision < ?", (revision - 2000,))
        return revision


def digest_token(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


class Handler(BaseHTTPRequestHandler):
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
        digest = self.cookie_digest()
        if not digest or not self.server.store.session(digest):
            raise RequestError(401, "sign_in")
        return digest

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
        token = self.server.store.issue_session(self.cookie_digest())
        self.reply(204, Set_Cookie=self.session_cookie(token, SESSION_SECONDS))

    @staticmethod
    def session_cookie(token, seconds):
        return f"{COOKIE}={token}; Path={API}; Max-Age={seconds}; Secure; HttpOnly; SameSite=Strict"

    def dispatch(self):
        path = urlsplit(self.path).path
        if self.command != "GET" and self.headers.get("Origin") != self.server.origin:
            raise RequestError(403, "wrong_origin")
        if path == API + "session":
            if self.command == "POST":
                self.login()
            elif self.command == "DELETE":
                self.server.store.close_session(self.cookie_digest())
                self.reply(204, Set_Cookie=self.session_cookie("", 0))
            elif self.command == "GET":
                self.require_session()
                self.reply(204)
            else:
                raise RequestError(405, "method")
            return
        if path != API + "snapshot":
            raise RequestError(404, "not_found")
        self.require_session()
        if self.command == "GET":
            revision, body = self.server.store.read(self.headers.get("If-None-Match"))
            if body is None:
                self.reply(304, ETag=f'"{revision}"')
            else:
                self.reply(200, {"revision": revision, "snapshot": json.loads(body)}, ETag=f'"{revision}"')
        elif self.command == "PUT":
            request = self.json_body(MAX_SNAPSHOT)
            base, request_id, snapshot = request.get("revision"), request.get("requestId"), request.get("snapshot")
            if type(base) is not int or not 0 <= base < 2**53 or not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{20,80}", request_id):
                raise RequestError(400, "invalid_revision")
            try:
                validate(snapshot)
                body = json.dumps(snapshot, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
                body.encode("utf-8")
            except (ValueError, TypeError, RecursionError):
                raise RequestError(400, "invalid_records") from None
            revision = self.server.store.save(base, request_id, body)
            self.reply(200, {"revision": revision})
        else:
            raise RequestError(405, "method")

    def handle_request(self):
        try:
            self.dispatch()
        except RequestError as error:
            self.reply(error.status, {"error": error.code})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except sqlite3.Error:
            self.log_error("database temporarily unavailable")
            self.reply(503, {"error": "storage"})

    do_GET = do_PUT = do_POST = do_DELETE = handle_request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--database", type=Path)
    parser.add_argument("--account", type=Path)
    options = parser.parse_args()
    database = options.database or Path(os.environ["STATE_DIRECTORY"]) / "records.sqlite3"
    account = options.account or Path(os.environ["CREDENTIALS_DIRECTORY"]) / "account"
    with ThreadingHTTPServer(("127.0.0.1", options.port), Handler) as server:
        server.origin = options.origin
        server.account = json.loads(account.read_text(encoding="utf-8"))
        server.store = Store(database)
        server.serve_forever()


if __name__ == "__main__":
    main()
