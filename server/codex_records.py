"""Scoped reads and single-record edits. No snapshot replacement, deletes or attachment bodies."""

from copy import deepcopy
from datetime import date, datetime, timezone, timedelta
import re

if __package__:
    from .codex_access import ConnectorError
else:
    from codex_access import ConnectorError


BEIJING = timezone(timedelta(hours=8))
KINDS = ('threads', 'todos', 'entries', 'schedules')
FIELDS = {
    'threads': 'id title parent_id status due_date counterpart note created_at updated_at last_activity_at waiting_since closed_at',
    'todos': 'id title thread_id due_date done done_at created_at',
    'entries': 'id content occurred_at created_at updated_at',
    'schedules': 'id title date updated_at',
}
ALLOWED = {
    'create_thread': 'title due_date counterpart parent_id status',
    'update_thread': 'id title due_date counterpart status',
    'add_todo': 'title thread_id due_date',
    'update_todo': 'id title thread_id due_date done',
    'record_entry': 'content thread_ids occurred_at',
    'update_entry': 'id content thread_ids occurred_at',
    'add_slot': 'date time text todo_id',
    'update_slot': 'date slot time text done',
}


def check(condition, message='参数不正确，请核对后重试。'):
    if not condition:
        raise ConnectorError(400, message)


def day(value):
    try:
        if isinstance(value, str) and date.fromisoformat(value).isoformat() == value:
            return value
    except ValueError:
        pass
    raise ConnectorError(400, '日期请用 YYYY-MM-DD。')


def stamp(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def moment(value):
    try:
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if dt.tzinfo:
            return stamp(dt)
    except (AttributeError, TypeError, ValueError, OverflowError):
        pass
    raise ConnectorError(400, '发生时间请用带时区的 ISO 日期时间。')


def select(row, fields):
    return {key: row[key] for key in fields.split() if key in row}


def find(data, kind, key):
    check(type(key) is int and key > 0, '请提供有效的记录编号。')
    row = next((r for r in data[kind] if r['id'] == key), None)
    if row is None:
        raise ConnectorError(404, '记录已不存在，请重新查询。')
    return row


def new_row(data, kind, now, **values):
    sequences = data['sequences']
    key = max(sequences.get(kind, 0), max((row['id'] for row in data[kind]), default=0)) + 1
    row = dict(id=key, created_at=now, **values)
    data[kind].append(row)
    sequences[kind] = key
    return row


def thread_status(data, row):
    children = {r['status'] for r in data['threads'] if r.get('parent_id') == row['id']}
    if not children:
        return row['status']
    return next(s for s in ('active', 'waiting', 'done') if s in children)


def public_row(data, kind, row):
    item = select(row, FIELDS[kind])
    key = row['id']
    if kind == 'threads':
        item['status'] = thread_status(data, row)
        link = f'/thread/{key}'
    elif kind == 'todos':
        owner = row.get('thread_id')
        link = (f'/thread/{owner}/todos' if owner else '/') + f'?todo={key}'
    elif kind == 'entries':
        owners = [x['thread_id'] for x in data['links'] if x['entry_id'] == key]
        item['thread_ids'] = owners
        link = (f'/thread/{owners[0]}/records' if owners else '/inbox') + f'?entry={key}'
    else:
        item['items'] = [dict(slot=i, **select(x, 'text time done thread_id todo_id focus'))
                         for i, x in enumerate(row['items'], 1)]
        link = '/schedules?date=' + row['date']
    return dict(item, link='#' + link)


def query(data, params):
    kind = params.get('kind')
    check(kind in KINDS)
    filters = {'threads': {'status'}, 'todos': {'done', 'thread_id'},
               'entries': {'thread_id'}, 'schedules': set()}
    check(set(params) <= {'kind', 'id', 'keyword', 'start', 'end', 'offset', 'limit'} | filters[kind])
    limit, offset = params.get('limit', 20), params.get('offset', 0)
    check(type(limit) is int and 1 <= limit <= 50 and type(offset) is int and offset >= 0)
    check(isinstance(params.get('keyword', ''), str))
    keyword = params.get('keyword', '').casefold().strip()
    start = day(params['start']) if 'start' in params else None
    end = day(params['end']) if 'end' in params else None
    check(not (start and end and start > end))
    if 'status' in params:
        check(params['status'] in ('active', 'waiting', 'done'))
    if 'done' in params:
        check(type(params['done']) is bool)
    owners = None
    if 'thread_id' in params:
        owner = params['thread_id']
        owners = {None} if owner is None else {find(data, 'threads', owner)['id']}
        if owner is not None:
            owners.update(row['id'] for row in data['threads'] if row.get('parent_id') == owner)
    rows = [find(data, kind, params['id'])] if 'id' in params else data[kind]
    matches = []
    archived = set()
    if kind == 'todos' and params.get('done') is False and 'id' not in params and owners is None:
        archived = {r['id'] for r in data['threads'] if thread_status(data, r) == 'done'}
    for row in rows:
        if row.get('thread_id') in archived:
            continue
        if 'done' in params and row['done'] != params['done']:
            continue
        item = public_row(data, kind, row)
        if 'status' in params and item['status'] != params['status']:
            continue
        if owners is not None and not owners.intersection(item.get('thread_ids') or [item.get('thread_id')]):
            continue
        key = item.get('date') or item.get('due_date')
        if kind == 'entries' and (start or end):
            key = datetime.fromisoformat(moment(row['occurred_at']).replace('Z', '+00:00')).astimezone(BEIJING).date().isoformat()
        if (start and (not key or key < start)) or (end and (not key or key > end)):
            continue
        text = [item.get(k) or '' for k in ('title', 'content', 'counterpart', 'note')]
        if keyword and keyword not in ' '.join(text + [x['text'] for x in item.get('items', [])]).casefold():
            continue
        matches.append(item)
    if kind == 'entries':
        matches.sort(key=lambda r: (r['occurred_at'], r['id']), reverse=True)
    elif kind == 'threads':
        matches.sort(key=lambda r: (r.get('last_activity_at') or r['created_at'], r['id']), reverse=True)
    else:
        matches.sort(key=lambda r: (r.get('done', False), r.get('date') or r.get('due_date') or '9999', r['id']))
    page = matches[offset:offset + limit]
    if 'id' not in params:
        for item in page:
            for field in ('content', 'note'):
                if len(item.get(field) or '') > 600:
                    item[field] = item[field][:600]
                    item['truncated'] = True
    return {'records': page, 'total': len(matches), 'next': offset + limit if offset + limit < len(matches) else None}


def change_todo(data, todo, fields, now):
    previous = todo.get('thread_id')
    if fields.get('thread_id') is not None:
        find(data, 'threads', fields['thread_id'])
    if 'done' in fields:
        todo['done_at'] = (todo.get('done_at') or now) if fields['done'] else None
    todo.update(fields)
    for schedule in data['schedules']:
        for item in schedule['items']:
            if item.get('todo_id') != todo['id']:
                continue
            if 'done' in fields:
                item['done'] = todo['done']
                schedule['updated_at'] = now
            if previous != todo.get('thread_id') and item.get('thread_id') in (None, previous):
                item['thread_id'] = todo.get('thread_id')
                schedule['updated_at'] = now


def edit_entry(data, entry, fields, now):
    ids = fields.pop('thread_ids', None)
    before = {x['thread_id'] for x in data['links'] if x['entry_id'] == entry['id']}
    if ids is not None:
        check(isinstance(ids, list) and len(ids) <= 100 and all(type(i) is int for i in ids))
        for key in ids:
            find(data, 'threads', key)
        check(len(ids) == len(set(ids)))
        data['links'] = [x for x in data['links'] if x['entry_id'] != entry['id']]
        data['links'].extend({'thread_id': key, 'entry_id': entry['id']} for key in ids)
        entry['is_inbox'] = not ids
    entry.update(fields, updated_at=now)
    for key in before.union(ids or []):
        thread = find(data, 'threads', key)
        linked = {x['entry_id'] for x in data['links'] if x['thread_id'] == key}
        thread['last_activity_at'] = max((r['occurred_at'] for r in data['entries'] if r['id'] in linked),
                                         default=thread['created_at'])
        if thread['status'] == 'waiting' and entry['id'] in linked:
            since = thread.get('waiting_since') or thread.get('updated_at') or thread['created_at']
            thread['waiting_since'] = max(since, entry['occurred_at'])


def span(value):
    match = re.fullmatch(r'([0-2]?\d:[0-5]\d)\s*[–—~～至到-]\s*([0-2]?\d:[0-5]\d)', value.strip())
    check(match, '请填写明确的起止时段，例如 09:00–10:00。')
    start, end = (s.zfill(5) for s in match.groups())
    check(start < end <= '24:00', '起止时间必须在同一天内。')
    return start, end


def edit_slot(data, args, now, add):
    target = day(args.pop('date', None))
    row = next((s for s in data['schedules'] if s['date'] == target), None)
    if add:
        if not row:
            row = new_row(data, 'schedules', now, date=target, title=target + ' 的安排', items=[])
        todo = find(data, 'todos', args['todo_id']) if 'todo_id' in args else None
        if todo:
            if todo.get('thread_id'):
                check(thread_status(data, find(data, 'threads', todo['thread_id'])) != 'done', '事项已完结。')
            check(not todo['done'] and not any(i.get('todo_id') == todo['id'] for i in row['items']), '待办已完成或当天已安排。')
            check('text' not in args or args['text'] == todo['title'], '关联待办时请使用待办原名。')
        check('time' in args and (todo or args.get('text')))
        item = dict(text=todo['title'] if todo else args['text'], done=False,
                    todo_id=todo['id'] if todo else None, thread_id=todo.get('thread_id') if todo else None)
        row['items'].append(item)
    else:
        slot = args.pop('slot', None)
        check(row and type(slot) is int and 1 <= slot <= len(row['items']) and args, '请核对安排日期和行号。')
        item = row['items'][slot - 1]
        if 'text' in args:
            check(not item.get('todo_id'), '有关联待办的时段请保留任务原名。')
            item['text'] = args['text']
        if 'done' in args:
            if item.get('todo_id'):
                change_todo(data, find(data, 'todos', item['todo_id']), {'done': args['done']}, now)
            else:
                item['done'] = args['done']
    if 'time' in args:
        start, end = span(args['time'])
        for other in row['items']:
            if other is not item:
                a, b = span(other['time'])
                check(end <= a or b <= start, '该时段已有安排，请重新选择。')
        item['time'] = start + '–' + end
    if 'time' in args or 'text' in args:
        row.pop('overlap_reason', None)
        row.pop('overlap_approval', None)
    row['updated_at'] = now
    return row


def edit(previous, action, params):
    """Return a new snapshot, leaving the old rows intact for the sync change journal."""
    check(isinstance(action, str) and action in ALLOWED and set(params) <= set(ALLOWED[action].split()))
    data = deepcopy(previous)
    data.setdefault('schedules', [])
    now = stamp(datetime.now(timezone.utc))
    fields = params.copy()
    for key in ('title', 'counterpart', 'text', 'time', 'content'):
        if key in fields:
            check(isinstance(fields[key], str))
            fields[key] = fields[key].strip()
            check((fields[key] or key == 'counterpart') and len(fields[key]) <= (30000 if key == 'content' else 2000))
    if fields.get('due_date') is not None:
        day(fields['due_date'])
    if 'occurred_at' in fields:
        fields['occurred_at'] = moment(fields['occurred_at'])
    if 'thread_ids' in fields:
        check(isinstance(fields['thread_ids'], list))
    if 'done' in fields:
        check(type(fields['done']) is bool)
    if 'status' in fields:
        check(fields['status'] in ('active', 'waiting', 'done'))
    if action in ('create_thread', 'update_thread'):
        kind = 'threads'
        if action == 'create_thread':
            check(fields.get('title'))
            if fields.get('parent_id') is not None:
                check(not find(data, kind, fields['parent_id']).get('parent_id'), '只支持两层事项。')
            row = new_row(data, kind, now, status='active', parent_id=None, counterpart='', due_date=None,
                          last_activity_at=now, waiting_since=None, closed_at=None)
        else:
            row = find(data, kind, fields.pop('id', None))
            check(fields)
            if 'status' in fields:
                check(not any(r.get('parent_id') == row['id'] for r in data[kind]), '主事项状态由子事项汇总。')
        if fields.get('status', row['status']) != row['status']:
            row['waiting_since'] = now if fields['status'] == 'waiting' else None
            row['closed_at'] = now if fields['status'] == 'done' else None
        row.update(fields, updated_at=now)
    elif action in ('add_todo', 'update_todo'):
        kind = 'todos'
        if action == 'add_todo':
            check(fields.get('title'))
            row = new_row(data, kind, now, thread_id=None, done=False, done_at=None, sort_order=0, due_date=None)
        else:
            row = find(data, kind, fields.pop('id', None))
            check(fields)
        change_todo(data, row, fields, now)
    elif action in ('record_entry', 'update_entry'):
        kind = 'entries'
        if action == 'record_entry':
            check(fields.get('content'))
            row = new_row(data, kind, now, source='text', occurred_at=now, is_inbox=True)
        else:
            row = find(data, kind, fields.pop('id', None))
            check(fields)
            row['edited'] = True
        edit_entry(data, row, fields, now)
    else:
        kind = 'schedules'
        row = edit_slot(data, fields, now, action == 'add_slot')
    return data, public_row(data, kind, row)
