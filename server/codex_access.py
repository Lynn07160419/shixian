"""Device grants for the local Codex client. Independent of web and study sessions."""

import hashlib
import hmac
import json
import os
import secrets
from threading import Lock
import time


class ConnectorError(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status = status
        self.code = code


def _digest(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


class Devices:
    def __init__(self, path):
        self.path = path
        self.lock = Lock()
        self.pending = {}

    def _read(self):
        try:
            return json.loads(self.path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return []
        except (OSError, ValueError):
            raise ConnectorError(503, '暂时无法读取连接设置。') from None

    def _save(self, devices):
        temp = self.path.with_suffix('.tmp')
        try:
            with open(os.open(temp, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600), 'w') as out:
                json.dump(devices, out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, self.path)
        except OSError:
            raise ConnectorError(503, '连接设置未保存，请稍后再试。') from None

    def start(self):
        # The pairing code alone never grants API access. Only the installer gets the secret.
        with self.lock:
            now = time.monotonic()
            self.pending = {k: v for k, v in self.pending.items() if v[1] > now}
            if len(self.pending) >= 256:
                raise ConnectorError(429, '待连接设备过多，请稍后再试。')
            code, token = secrets.token_hex(8), secrets.token_urlsafe(32)
            self.pending[code] = (_digest(token), now + 300)
            return {'code': code, 'token': token}

    def list(self):
        with self.lock:
            return [{k: row[k] for k in ('id', 'mode', 'created')} for row in self._read()]

    def approve(self, code, mode):
        if not isinstance(code, str) or mode not in ('read', 'write'):
            raise ConnectorError(400, '请选择连接权限。')
        with self.lock:
            request = self.pending.get(code)
            if not request or request[1] <= time.monotonic():
                raise ConnectorError(410, '本次连接已失效，请在电脑上重新发起连接。')
            rows = self._read()
            if len(rows) >= 10:
                raise ConnectorError(409, '请先断开不再使用的设备。')
            rows.append({'id': code, 'mode': mode, 'created': int(time.time()), 'digest': request[0]})
            self._save(rows)
            del self.pending[code]

    def revoke(self, device_id):
        with self.lock:
            self._save([row for row in self._read() if row['id'] != device_id])

    def require(self, header, write=False):
        scheme, _, token = header.partition(' ')
        if scheme.lower() == 'bearer' and len(token) == 43:
            digest = _digest(token)
            with self.lock:
                for row in self._read():
                    if hmac.compare_digest(row['digest'], digest):
                        if write and row['mode'] != 'write':
                            raise ConnectorError(403, '这个连接只有读取权限。')
                        return row['mode']
        raise ConnectorError(401, '事线尚未授权或已断开。请在这台电脑运行 shixian connect。')
