import { el, glyph } from '../dom.js';
import { confirmDialog } from '../ui.js';
import { editSlot } from './slot-editor.js';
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
    el('colgroup', {}, [el('col', { class: 'schedule-time-column' }), el('col')]),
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

/** 同日草案就地修改，只有明确保存才更新正式安排。 */
export function scheduleDraftPreview(draft, { saved = false, basedOn, onSaved, onEdit, onBusy } = {}) {
  const version = basedOn ?? null;
  const node = el('section', { class: 'schedule-draft', 'aria-label': '全天安排表', dataset: { saved: String(saved) } });
  const heading = el('h2', { text: `${draft.date} · 全天安排` });
  const state = el('span', { class: 'draft-state small', role: 'status' });
  const table = el('div');
  const note = el('p', { class: 'schedule-overlap small muted', hidden: true });
  const warning = el('p', { class: 'draft-warning small', hidden: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn action', text: '保存安排', onClick: submit });
  const adjust = el('button', { class: 'text-link', text: '微调', onClick: () => {
    editing = !editing; draw(); adjust.focus({ preventScroll: true });
  } });
  const add = el('button', { class: 'text-link', onClick: () => edit(-1) }, [glyph('plus'), '加一项']);
  const undo = el('button', { class: 'text-link', text: '撤销调整', onClick: async () => {
    try { await apply(previous, true); } catch (failure) { error.textContent = failure.message; }
  } });
  const path = `/schedules?date=${draft.date}`;
  const open = el('a', { class: 'text-link', href: '#' + path, text: '查看当天安排', onClick: e => followLink(e, path) });
  const check = el('button', { class: 'text-link', text: '重新核对课表', onClick: load });
  node.append(el('div', { class: 'draft-heading' }, [heading, state]), table, note, warning, error,
    el('div', { class: 'draft-actions' }, [save, adjust, add, undo, open, check]));
  let reviewed = reviews.get(draftKey(draft));
  let saving = false, busy = false, editing = false, checking = false, previous = null;
  let changes = [];
  const stale = () => !saved && (repo.scheduleOn(draft.date)?.updated_at || null) !== version;
  const asSchedule = () => ({ ...draft, items: draft.items.map(item => ({ ...item, done: false })) });
  validateSchedule(asSchedule());

  function sync() {
    const outdated = stale();
    const locked = busy || saving || checking;
    const blocked = saved || outdated;
    open.hidden = !blocked;
    check.hidden = !!reviewed || checking;
    check.disabled = locked;
    if (outdated) error.textContent = '这天的安排已有更新。请查看最新安排，告诉我还要改哪里。';
    state.textContent = saved ? '已保存' : outdated ? '旧草案' : checking ? '核对课表中…' : '未保存草案';
    save.disabled = locked || blocked || !reviewed;
    save.hidden = blocked;
    save.textContent = saving ? '正在处理…' : saved ? '已保存' : reviewed?.overlap_approval ? '按指定时间保存' : '保存安排';
    adjust.hidden = blocked;
    adjust.disabled = locked || !reviewed;
    adjust.setAttribute('aria-pressed', String(editing));
    adjust.textContent = editing ? '收起编辑' : '微调';
    add.hidden = !editing || blocked;
    undo.hidden = !previous || blocked;
    add.disabled = undo.disabled = locked;
    for (const button of table.querySelectorAll('.slot-edit')) button.disabled = locked || blocked;
    warning.hidden = blocked || !changes.length;
    if (!warning.hidden) warning.textContent = `保存后会移除原安排中的 ${changes.length} 项：${changes.map(item => item.text).join('、')}。`;
  }
  function draw() {
    const events = reviewed?.events || [];
    table.replaceChildren(scheduleTable(asSchedule(), { events, onEdit: editing && !saved ? edit : null }));
    const remaining = [...draft.items];
    changes = (repo.scheduleOn(draft.date)?.items || []).filter(old => {
      const index = remaining.findIndex(item => old.todo_id ? item.todo_id === old.todo_id : !item.todo_id && item.text === old.text);
      if (index < 0) return true;
      remaining.splice(index, 1);
      return false;
    });
    note.hidden = !reviewed?.overlap_approval;
    if (!note.hidden) {
      const names = [...new Set(reviewed.conflicts.flatMap(row => row.events || []).map(event => `「${event.title || '有事'}」`))];
      note.textContent = `部分任务与${names.join('、')}同时进行，原日程保留。`;
    }
    sync();
  }
  function review(value) {
    reviewed = value;
    rememberScheduleDraft(draft, value);
    draw();
  }
  async function load() {
    checking = true;
    error.textContent = '';
    sync();
    try { review(await checkSchedule(draft)); }
    catch (failure) { error.textContent = failure.message; }
    finally { checking = false; sync(); }
  }
  function edit(index) {
    if (busy || saving || saved || stale()) return;
    editSlot({ date: draft.date, index, preview: {
      schedule: asSchedule(), events: reviewed?.events || [],
      apply: items => apply({ ...draft, items: items.map(({ done, ...item }) => item) }),
    } });
  }
  function lock(value) {
    saving = value;
    onBusy?.(value);
    sync();
  }
  async function apply(next, reverting = false) {
    if (!next || saving || busy || saved || stale()) throw new Error('这张表已有变化，请重新查看。');
    lock(true);
    try {
      validateSchedule({ ...next, items: next.items.map(item => ({ ...item, done: false })) });
      const latest = await ensureScheduleAvailable(next);
      if (!node.isConnected || stale()) throw new Error('这张表已有变化，请重新查看。');
      previous = reverting ? null : draft;
      draft = next;
      error.textContent = '';
      review(latest);
      onEdit?.(draft);
    } finally { lock(false); }
  }
  async function submit() {
    if (save.disabled || saving || busy || saved || !reviewed || stale()) return;
    error.textContent = ''; lock(true);
    try {
      if (changes.length && !await confirmDialog({
        title: '替换这天的安排？', message: `保存后，以下原安排不再保留。关联的待办不受影响。\n${changes.map(item => item.time + ' ' + item.text).join('\n')}`,
        confirmText: '替换并保存',
      })) return;
      const latest = await ensureScheduleAvailable(draft);
      if (!node.isConnected) return;
      if (latest.overlap_approval && latest.overlap_approval !== reviewed.overlap_approval) {
        review(latest);
        error.textContent = '课表刚有变化，请核对这张表，再确认保存。';
        return;
      }
      const accepted = { ...draft };
      if (latest.overlap_approval) accepted.overlap_approval = latest.overlap_approval;
      const record = await repo.saveSchedule(accepted, { expectedScheduleVersion: version });
      saved = true;
      editing = false;
      node.dataset.saved = 'true';
      review(latest);
      onSaved?.(record);
      if (!node.isConnected) document.dispatchEvent(new Event('shixian:records-saved'));
    } catch (failure) {
      if (failure.code === 'schedule_conflict') {
        try { review(await checkSchedule(draft)); } catch { /* 沿用最后一次可见的课表。 */ }
        error.textContent = '课表刚有变化，可以微调时段，也可以继续聊天。';
      } else error.textContent = failure.message;
    } finally { lock(false); }
  }
  draw();
  if (!reviewed) load();
  return { node, setBusy(value) { if (value !== busy) { busy = value; sync(); } } };
}
