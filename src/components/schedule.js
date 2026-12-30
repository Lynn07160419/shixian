import { el, glyph } from '../dom.js';
import { followLink, todoPath } from '../router.js';
import * as repo from '../repo.js';
import { validateSchedule, dailyScheduleRows, cancelledLabel } from '../schedule-data.js';
import { ensureScheduleAvailable, checkSchedule } from '../study.js';

const reviews = new Map();
const draftKey = draft => JSON.stringify(draft);
export function rememberScheduleDraft(draft, availability) {
  reviews.set(draftKey(draft), availability);
  if (reviews.size > 10) reviews.delete(reviews.keys().next().value);
}

const RHYTHM = { focus: '专注', break: '休息', buffer: '机动' };

export function scheduleTable(schedule, { interactive = false, onChange, onEdit, events = [] } = {}) {
  const body = el('tbody');
  for (const item of dailyScheduleRows(schedule, events)) {
    const index = item.index;
    const todo = item.todo_id ? repo.getTodo(item.todo_id) : null;
    const done = !item.fixed && (todo ? todo.done : item.done);
    const thread = !item.fixed && repo.getThread(todo?.thread_id || item.thread_id);
    const path = todo ? todoPath(todo)
      : thread ? `/thread/${thread.id}` : null;
    const cancelled = item.cancelled ? cancelledLabel(item.text) : null;
    const label = (cancelled ? cancelled.name : item.text) + (item.place ? `（${item.place}）` : '');
    const title = path ? el('a', { class: 'schedule-task__title', text: label, href: `#${path}`,
      dataset: { navKey: `schedule:${schedule.id || schedule.date}:${index}` }, onClick: event => followLink(event, path) })
      : el('span', { class: 'schedule-task__title', text: label });
    // 专注节奏是这一条任务内部的时间说明：小字列在任务名下面，不另成一行、不另带勾选框或链接。
    const rhythm = item.segments ? el('ol', { class: 'schedule-rhythm', 'aria-label': '专注节奏' }, item.segments.map(segment =>
      el('li', { dataset: { kind: segment.kind, start: String(segment.start), end: String(segment.end) } }, [
        el('span', { class: 'schedule-rhythm__time', text: segment.time }),
        el('span', { text: `${RHYTHM[segment.kind]} ${segment.minutes} 分钟` }),
      ]))) : null;
    const tag = cancelled ? el('span', { class: 'schedule-tag', text: cancelled.tag }) : null;
    const checkbox = interactive && item.checkable ? el('button', {
      class: 'schedule-check', type: 'button', role: 'checkbox', 'aria-checked': String(!!done),
      'aria-label': `${done ? '重新打开' : '完成'}「${item.text}」`,
      dataset: { scheduleItem: String(index) }, text: done ? '✓' : '',
      onClick: () => onChange(index, !done),
    }) : null;
    const edit = onEdit && item.checkable ? el('button', {
      type: 'button', class: 'slot-edit', 'aria-label': `修改安排「${item.text}」`, 'aria-haspopup': 'dialog',
      dataset: { navKey: `slot:${schedule.id}:${index}` }, onClick: () => onEdit(index),
    }, [glyph('pen')]) : null;
    body.appendChild(el('tr', { dataset: { done: String(!!done), fixed: String(!!item.fixed), nested: String(!!item.nested),
      cancelled: String(!!item.cancelled), start: String(item.start), end: String(item.end) } }, [
      el('td', { class: 'schedule-table__time', text: item.time || '待安排' }),
      el('td', {}, [el('div', { class: 'schedule-table__item' }, [checkbox,
        el('div', { class: 'schedule-task' }, [el('div', { class: 'schedule-task__head' }, [title, tag]), rhythm]), edit])]),
    ]));
  }
  return el('table', { class: 'schedule-table' }, [
    el('thead', {}, [el('tr', {}, [el('th', { scope: 'col', text: '时间' }), el('th', { scope: 'col', text: '安排' })])]), body,
  ]);
}

/**
 * 标出「现在」所在的那一行和那一段专注节奏。只看今天；停课的课不算。
 * minute 是当天的第几分钟（0–1439）。
 */
export function markScheduleNow(table, minute) {
  if (!table) return;
  table.querySelectorAll('.schedule-now').forEach(node => node.remove());
  const live = (node) => Number(node.dataset.start) <= minute && minute < Number(node.dataset.end);
  for (const row of table.querySelectorAll('tbody tr')) {
    const now = minute !== null && row.dataset.cancelled !== 'true' && live(row);
    row.dataset.now = String(now);
    if (now) row.cells[0].append(el('span', { class: 'schedule-now', text: '现在' }));
    for (const segment of row.querySelectorAll('.schedule-rhythm li')) {
      segment.dataset.now = String(now && live(segment));
      if (segment.dataset.now === 'true') segment.setAttribute('aria-current', 'time');
      else segment.removeAttribute('aria-current');
    }
  }
}

/** A persistent inline plan: reading or continuing the chat never cancels it. */
export function scheduleDraftPreview(draft, { saved = false, basedOn, onSaved } = {}) {
  const preview = { ...draft, items: draft.items.map(item => ({ ...item, done: false })) };
  validateSchedule(preview);
  // null 表示生成草案时还没有这天的安排。字段缺失则是旧对话，不能据此覆盖已保存的安排。
  const version = basedOn === undefined ? null : basedOn;
  const node = el('section', { class: 'schedule-draft', 'aria-label': '全天安排表', dataset: { saved: String(saved) } });
  const table = el('div');
  const note = el('p', { class: 'schedule-overlap small muted', hidden: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary', text: '保存安排', onClick: submit });
  const path = `/schedules?date=${draft.date}`;
  const open = el('a', { class: 'text-link', href: '#' + path, text: '查看当天安排', onClick: e => followLink(e, path) });
  node.append(el('h2', { text: `${draft.date} · 全天安排` }), table, note, error, save, open);
  let reviewed = reviews.get(draftKey(draft));
  let saving = false, busy = false;
  function sync() {
    const stale = !saved && (repo.scheduleOn(draft.date)?.updated_at || null) !== version;
    open.hidden = !saved && !stale;
    if (stale) error.textContent = '这天的安排已有更新。请查看最新安排，告诉我还要改哪里。';
    save.disabled = saving || busy || saved || stale || !reviewed;
    save.textContent = saving ? '正在保存…' : saved ? '已保存' : reviewed?.overlap_approval ? '按指定时间保存' : '保存安排';
  }
  function review(value) {
    reviewed = value;
    rememberScheduleDraft(draft, value);
    table.replaceChildren(scheduleTable(preview, { events: value.events || [] }));
    note.hidden = !value.overlap_approval;
    const names = [...new Set(value.conflicts.flatMap(row => row.events || []).map(event => `「${event.title || '有事'}」`))];
    note.textContent = value.overlap_approval ? `按你的要求，部分任务与${names.join('、')}同时进行，原日程保留。` : '';
    sync();
  }
  async function submit() {
    if (saving || busy || saved || !reviewed || save.disabled) return;
    saving = true; error.textContent = ''; sync();
    try {
      const latest = await ensureScheduleAvailable(draft);
      if (latest.overlap_approval && latest.overlap_approval !== reviewed.overlap_approval) {
        review(latest);
        error.textContent = '课表刚有变化，请核对这张表，再确认保存。';
        return;
      }
      const accepted = { ...draft };
      if (latest.overlap_approval) accepted.overlap_approval = latest.overlap_approval;
      const record = await repo.saveSchedule(accepted, { expectedScheduleVersion: version });
      saved = true; node.dataset.saved = 'true';
      onSaved?.(record);
    } catch (failure) {
      if (failure.code === 'schedule_conflict') {
        try { review(await checkSchedule(draft)); } catch { /* Keep the last visible plan. */ }
        error.textContent = '课表刚有变化，可以继续聊天调整这张表。';
      } else error.textContent = failure.message;
    } finally { saving = false; sync(); }
  }
  if (reviewed) review(reviewed);
  else {
    table.append(scheduleTable(preview)); sync();
    checkSchedule(draft).then(review).catch(failure => { error.textContent = failure.message; });
  }
  return { node, setBusy(value) { busy = value; sync(); } };
}
