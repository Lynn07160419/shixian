"""Validate structured focus blocks; never rely on model-written duration arithmetic."""
import re


def validate_focus(item):
    if 'focus' not in item:
        return
    focus = item['focus']
    limits = {'work_minutes': (1, 480), 'session_minutes': (5, 90), 'break_minutes': (0, 30)}
    if (not isinstance(focus, dict) or set(focus) != set(limits)
            or any(type(focus[key]) is not int or not lower <= focus[key] <= upper
                   for key, (lower, upper) in limits.items())):
        raise ValueError('focus parameters')
    match = re.fullmatch(r'([0-2]?\d:[0-5]\d)\s*[–—~～至到-]\s*([0-2]?\d:[0-5]\d)', item['time'])
    if not match:
        raise ValueError('focus time')
    start, end = [int(value.split(':')[0]) * 60 + int(value.split(':')[1]) for value in match.groups()]
    needed = focus['work_minutes'] + (focus['work_minutes'] - 1) // focus['session_minutes'] * focus['break_minutes']
    if not 0 <= start < end <= 1440 or end - start < needed:
        raise ValueError('focus duration')
