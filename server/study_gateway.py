"""Loopback-only adapter to the study site's calendar and classroom queries."""

import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


class Gateway:
    def __init__(self, personal, owner, owner_id=None, classrooms=None):
        self.personal = personal
        self.classrooms = classrooms
        self.owner = owner.casefold()
        with personal.db() as db:
            user = db.execute('SELECT id FROM users WHERE username=?', (self.owner,)).fetchone()
            if not user or owner_id and owner_id != user['id']:
                raise ValueError('The linked study account does not exist')
            self.owner_id = owner_id or user['id']

    def identity(self, cookie):
        with self.personal.db() as db:
            token, session = self.personal.session({'HTTP_COOKIE': cookie}, db)
            user = db.execute('SELECT id,username FROM users WHERE id=?', (session['user_id'],)).fetchone() if session else None
        return {'authenticated': bool(user), 'linked': bool(user and user['id'] == self.owner_id and user['username'].casefold() == self.owner)}

    def link(self):
        headers = []
        with self.personal.db() as db:
            user = db.execute('SELECT id FROM users WHERE username=? AND id=?', (self.owner, self.owner_id)).fetchone()
            if not user:
                return {'status': 401, 'body': {'error': '关联的自习账号已不存在。'}, 'cookies': []}
            self.personal.new_session(db, headers, user_id=user['id'])
        return {'status': 200, 'body': {'connected': True},
                'cookies': [value for name, value in headers if name == 'Set-Cookie']}

    def query_classrooms(self, cookie, query):
        if not self.identity(cookie)['linked']:
            return {'status': 401, 'body': {'error': '请使用关联的自习账号登录。'}}
        if not self.classrooms:
            return {'status': 503, 'body': {'error': '空闲教室查询暂不可用。'}}
        return self.classrooms.query(cookie, query)

    def call(self, method, path, cookie, body=None):
        route = urlsplit(path)
        allowed = (route.path == '/api/me/calendar' and method == 'GET'
                   or route.path == '/api/me/courses' and method in ('GET', 'POST')
                   or re.fullmatch(r'/api/me/courses/[a-f0-9]{32}', route.path) and method in ('PATCH', 'DELETE')
                   or route.path == '/api/auth/logout' and method == 'POST')
        if not allowed or route.scheme or route.netloc or route.fragment:
            return {'status': 404, 'body': {'error': '不支持这个课表操作。'}, 'cookies': []}
        if not self.identity(cookie)['linked']:
            return {'status': 401, 'body': {'error': '请使用关联的自习账号登录。'}, 'cookies': []}
        # Reuse the source API's validation, ownership, recurrence, version and CSRF checks.
        with self.personal.db() as db:
            token, _ = self.personal.session({'HTTP_COOKIE': cookie}, db)
        import hashlib
        raw = json.dumps(body or {}, ensure_ascii=False).encode()
        env = {'REQUEST_METHOD': method, 'PATH_INFO': route.path, 'QUERY_STRING': route.query,
               'HTTP_HOST': self.personal.host, 'HTTP_ORIGIN': self.personal.origin,
               'HTTP_COOKIE': cookie, 'HTTP_X_CSRF_TOKEN': hashlib.sha256(('csrf:' + token).encode()).hexdigest(),
               'REMOTE_ADDR': '127.0.0.1', 'CONTENT_TYPE': 'application/json',
               'CONTENT_LENGTH': str(len(raw)), 'wsgi.input': io.BytesIO(raw)}
        response = {}
        def start(status, headers):
            response.update(status=int(status.split()[0]), cookies=[value for name, value in headers if name == 'Set-Cookie'])
        response['body'] = json.loads(b''.join(self.personal(env, start)))
        return response


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != '/bridge' or not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + self.server.key):
            self.send_error(403)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 128 * 1024:
                raise ValueError()
            value = json.loads(self.rfile.read(size))
            cookie = value.get('cookie', '')
            if not isinstance(cookie, str) or len(cookie) > 8192:
                raise ValueError()
            operation = value.get('operation')
            if operation == 'identity':
                result = self.server.gateway.identity(cookie)
            elif operation == 'link':
                result = self.server.gateway.link()
            elif operation == 'api':
                result = self.server.gateway.call(value.get('method'), value.get('path', ''), cookie, value.get('body'))
            elif operation == 'classrooms':
                result = self.server.gateway.query_classrooms(cookie, value.get('query'))
            else:
                raise ValueError()
            raw = json.dumps(result, ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(raw)
        except (ValueError, TypeError, KeyError):
            self.send_error(400)
        except (BrokenPipeError, ConnectionResetError):
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--personal-scripts', type=Path, required=True)
    parser.add_argument('--database', type=Path, required=True)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--port', type=int, default=8802)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    sys.path.insert(0, str(args.personal_scripts))
    from personal_api import PersonalAPI
    from classroom_query import ClassroomQuery
    personal = PersonalAPI(args.database, origin=config.get('origin', 'https://39.96.206.228'))
    with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
        server.key = config['key']
        classrooms = ClassroomQuery(args.personal_scripts.parent / 'site/dist', personal.origin)
        server.gateway = Gateway(personal, config['owner'], config['owner_id'], classrooms)
        server.serve_forever()


if __name__ == '__main__':
    main()
