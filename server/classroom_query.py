"""Read-only classroom adapter using the source HTTP access checks and JS engine."""
from datetime import datetime
import json
from pathlib import Path
import shutil
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


class ClassroomQuery:
    def __init__(self, site, origin, address='http://127.0.0.1:8792/api/data'):
        self.site, self.origin, self.address = str(site), origin, address
        self.node = shutil.which('node')
        self.opener = build_opener(NoRedirect)

    def query(self, cookie, query):
        if not self.node:
            return {'status': 503, 'body': {'error': '空闲教室查询暂不可用。'}}
        request = Request(self.address, headers={'Host': self.origin.split('://', 1)[1],
                          'Origin': self.origin, 'Cookie': cookie, 'Accept': 'application/json'})
        try:
            with self.opener.open(request, timeout=4) as response:
                raw = response.read(2 * 1024 * 1024 + 1)
                if len(raw) > 2 * 1024 * 1024:
                    raise ValueError()
                data = json.loads(raw)
            now = datetime.now(ZoneInfo('Asia/Shanghai'))
            payload = {'data': data, 'query': query, 'now': {'date': now.date().isoformat(),
                       'time': now.strftime('%H:%M'), 'iso': now.isoformat()}}
            result = subprocess.run([self.node, str(Path(__file__).with_suffix('.mjs')), self.site],
                                    input=json.dumps(payload), text=True, capture_output=True, timeout=3, check=True)
            return json.loads(result.stdout)
        except HTTPError as error:
            status = 403 if error.code in (401, 403) else 503
            error.close()
            return {'status': status, 'body': {'error': '请先在去哪儿自习完成访问验证。' if status == 403 else '自习平台的教室数据暂不可用，请稍后重试。'}}
        except (OSError, URLError, ValueError, subprocess.SubprocessError):
            return {'status': 503, 'body': {'error': '暂时连不上空闲教室查询，请稍后重试。'}}
