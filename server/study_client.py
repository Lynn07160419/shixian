"""Authenticated local study adapter and calendar conflict checks."""

from datetime import date, datetime, timedelta
from http.cookies import CookieError, SimpleCookie
import hashlib
import hmac
import json
import re
from urllib.error import URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

try:
    from .schedule_math import validate_focus
except ImportError:
    from schedule_math import validate_focus


class StudyError(Exception):
    def __init__(self, status, message):
        self.status, self.code = status, message
        super().__init__(message)


def study_cookie(headers):
    try:
        cookies = SimpleCookie()
        cookies.load(headers or '')
        value = cookies.get('__Host-pku_session')
        if value and re.fullmatch(r'[a-f0-9]{64}', value.value):
            return '__Host-pku_session=' + value.value
    except CookieError:
        pass
    return ''


# 课表里给某一次标了「停课」或「（取消）」：照常显示，但这段时间不算占用，可以安排别的事。
CANCELLED_MARK = re.compile(r'[（(【\[]\s*(?:停课|已?取消)\s*[）)】\]]|停课\s*$|^\s*停课\s*[:：｜|—-]')


def is_cancelled(event):
    return bool(CANCELLED_MARK.search(event.get('title') or ''))


def timetable_conflicts(schedule, events):
    busy = [event for event in events if event['date'] == schedule['date'] and not is_cancelled(event)]
    conflicts = []
    for index, item in enumerate(schedule['items']):
        time = item.get('time', '').strip()
        match = re.fullmatch(r'([0-2]?\d:[0-5]\d)\s*[–—~～至到-]\s*([0-2]?\d:[0-5]\d)', time)
        if not busy:
            continue
        if not match:
            conflicts.append({'index': index, 'error': '当天有课程或其他占用，请使用 HH:mm–HH:mm 标明安排的起止时间。'})
            continue
        start, end = (f'{int(value.split(":")[0]):02d}:{value.split(":")[1]}' for value in match.groups())
        if end <= start or end > '24:00' or start >= '24:00':
            conflicts.append({'index': index, 'error': '请填写有效、同一天的起止时间。'})
            continue
        overlaps = [event for event in busy if start < event['end_time'] and end > event['start_time']]
        if overlaps:
            conflicts.append({'index': index, 'error': '安排与课表占用时间重叠。', 'events': overlaps})
    return conflicts


class StudyClient:
    def __init__(self, config):
        self.config = config
        address = urlsplit(config.get('url', 'http://127.0.0.1:8802/bridge'))
        if address.scheme != 'http' or address.hostname != '127.0.0.1':
            raise ValueError('Study gateway must use loopback')
        self.url = address.geturl()

    def request(self, operation, cookie='', **values):
        payload = json.dumps({'operation': operation, 'cookie': study_cookie(cookie), **values}, ensure_ascii=False).encode()
        request = Request(self.url, data=payload, headers={'Authorization': 'Bearer ' + self.config['key'], 'Content-Type': 'application/json'})
        try:
            with urlopen(request, timeout=8) as response:
                value = json.loads(response.read(2 * 1024 * 1024))
        except (OSError, URLError, ValueError):
            raise StudyError(503, '暂时连不上自习平台，请稍后重试。') from None
        if value.get('status', 200) >= 400:
            raise StudyError(value['status'], value.get('body', {}).get('error', '课表操作未完成。'))
        return value

    def identity(self, cookie):
        return self.request('identity', cookie)

    def link(self):
        return self.request('link')

    def api(self, method, path, cookie, body=None):
        return self.request('api', cookie, method=method, path=path, body=body)

    def calendar(self, cookie, start=None, end=None):
        today = datetime.now(ZoneInfo('Asia/Shanghai')).date()
        start = start or today.isoformat()
        try:
            start_day = date.fromisoformat(start)
            end = end or (start_day + timedelta(days=13)).isoformat()
            if not 0 <= (date.fromisoformat(end) - start_day).days < 90:
                raise ValueError()
        except (ValueError, TypeError):
            raise StudyError(400, '请填写有效日期，每次最多查询连续 90 天。') from None
        value = self.api('GET', '/api/me/calendar?' + urlencode({'start': start, 'end': end}), cookie)['body']
        events = [{**event, 'cancelled': is_cancelled(event)} for event in value['events']]
        return {'connected': True, 'start': start, 'end': end, 'events': events,
                'courses': value['courses'], 'revision': value['user']['revision']}

    def classrooms(self, cookie, query):
        return self.request('classrooms', cookie, query=query)['body']

    def check_schedule(self, cookie, schedule):
        try:
            for item in schedule['items']:
                validate_focus(item)
        except ValueError:
            raise StudyError(400, '学习和休息的分钟数不匹配，请重新整理时间段。') from None
        calendar = self.calendar(cookie, schedule['date'], schedule['date'])
        conflicts = timetable_conflicts(schedule, calendar['events'])
        approval = self.overlap_approval(schedule, conflicts)
        return {'connected': True, 'conflicts': conflicts, 'overlap_approval': approval,
                'events': calendar['events'], 'revision': calendar['revision']}

    def overlap_approval(self, schedule, conflicts):
        reason = schedule.get('overlap_reason')
        if (not isinstance(reason, str) or not reason.strip() or len(reason) > 1000
                or not conflicts or any(not row.get('events') for row in conflicts)):
            return None
        # Bind consent to the reviewed plan and occupied occurrences, not every future conflict.
        fields = ('id', 'version', 'date', 'original_date', 'start_time', 'end_time', 'title')
        reviewed = [{'index': row['index'], 'events': sorted(
            [{key: event.get(key) for key in fields} for event in row['events']],
            key=lambda event: json.dumps(event, sort_keys=True))} for row in conflicts]
        value = {'date': schedule['date'], 'reason': reason.strip(), 'conflicts': reviewed,
                 'items': [[item['time'].strip(), item.get('text', '').strip()] + ([item['focus']] if 'focus' in item else []) for item in schedule['items']]}
        raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
        return hmac.new(self.config['key'].encode(), b'schedule-overlap-v1:' + raw, hashlib.sha256).hexdigest()

    def check_device_schedule(self, previous, current):
        """Use the configured owner bridge only to check a schedule. No calendar session is shared with a device."""
        result = self.link()
        cookie = next((study_cookie(c) for c in result.get('cookies', []) if study_cookie(c)), '')
        if not cookie:
            raise StudyError(503, '无法核对课表，这次未保存。')
        try:
            self.validate_changes(cookie, previous, current)
        finally:
            self.api('POST', '/api/auth/logout', cookie)

    def validate_changes(self, cookie, previous, current):
        old = {row['date']: row for row in previous.get('schedules', [])}
        def timing(row):
            return [(item['time'], item['text'], item.get('focus')) for item in row['items']]
        for row in current.get('schedules', []):
            if row['date'] in old and timing(row) == timing(old[row['date']]):
                continue
            result = self.check_schedule(cookie, row)
            if result['conflicts']:
                approved = row.get('overlap_approval', '')
                if (result['overlap_approval'] and isinstance(approved, str)
                        and hmac.compare_digest(approved, result['overlap_approval'])):
                    continue
                event = next((event for conflict in result['conflicts'] for event in conflict.get('events', [])), None)
                detail = f"：{event['start_time']}–{event['end_time']}「{event['title'] or '有事'}」" if event else ''
                raise StudyError(422, '安排与课表时间冲突，请调整起止时间' + detail)
