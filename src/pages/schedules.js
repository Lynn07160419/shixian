import { el, glyph } from '../dom.js';
import { replaceRouteQuery, followLink, todoPath } from '../router.js';
import { topbar } from '../components/topbar.js';
import { choiceMenu } from '../components/choice-menu.js';
import { weekdays } from '../components/date-tools.js';
import { editSlot } from '../components/slot-editor.js';
import { scheduleTable, markScheduleNow } from '../components/schedule.js';
import { confirmDialog, toast, showReaction } from '../ui.js';
import { askAssistant } from '../components/ask.js';
import { addDays, ymd } from '../format.js';
import { dayName, validDay } from '../planning.js';
import * as repo from '../repo.js';
import { watchCalendar } from '../study.js';
import { sharedMode } from '../sync.js';

let controller = null;
export function destroy() { controller?.abort(); controller = null; }

export function render({ query = new URLSearchParams() } = {}) {
  destroy();
  controller = new AbortController();
  const { signal } = controller;
  const page = el('div', { class: 'overview-page schedule-page' });
  const requested = query.get('date');
  let date = validDay(requested) ? requested : ymd();
  let events = [];
  const picker = choiceMenu({ label: '查看已保存的安排', onSelect: select });
  const dateField = el('input', { type: 'date', 'aria-label': '跳到指定日期', onChange: () => {
    if (validDay(dateField.value)) select(dateField.value);
    else dateField.value = date;
  } });
  const currentDay = el('button', { class: 'text-link', text: '今天', onClick: () => select(ymd()) });
  const dates = el('div', { class: 'schedule-dates' }, [
    picker.node,
    el('div', { class: 'day-actions' }, [
      currentDay, el('label', { class: 'jump-date', title: '跳到指定日期' }, [glyph('calendar'), dateField]),
      el('button', { class: 'week-switch', 'aria-label': '上一周', onClick: () => select(addDays(date, -7)) }, ['上周']),
      el('button', { class: 'week-switch', 'aria-label': '下一周', onClick: () => select(addDays(date, 7)) }, ['下周']),
    ]),
  ]);
  const week = el('div');
  const timetable = el('a', { class: 'btn btn--sm', text: '课表', dataset: { navKey: 'schedule:timetable' },
    onClick: (event) => followLink(event, `/timetable?date=${date}`) });
  const tasks = el('a', { class: 'btn btn--sm', href: '#/tasks', text: '待办清单', onClick: e => followLink(e, '/tasks') });
  const heading = el('h1');
  const add = el('button', { class: 'btn action', 'aria-haspopup': 'dialog', onClick: () => edit() }, ['添加安排']);
  const arrange = el('button', { class: 'text-link', onClick: () => askAssistant(
    `${repo.scheduleOn(date) ? '帮我调整' : '帮我拟定'} ${date} 的安排表。`, { intent: 'plan' },
  ) }, ['和 AI 安排']);
  const busy = el('section', { class: 'schedule-busy', role: 'status', hidden: true });
  const body = el('div');
  const empty = el('p', { class: 'day-empty muted', text: '当天暂无安排。' });
  const due = el('section', { class: 'day-due' });
  const del = el('button', { class: 'btn btn--sm btn--danger schedule-delete', text: '删除这天的安排', onClick: remove });
  const overlap = el('p', { class: 'small muted schedule-overlap' });
  page.append(topbar({ back: true, title: '安排表', actions: sharedMode ? [tasks, timetable] : [tasks] }),
    dates, week, el('div', { class: 'schedule-heading' }, [heading,
      el('div', { class: 'day-actions' }, sharedMode ? [arrange, add] : [add])]),
    busy, body, empty, overlap, due, del);
  const refreshCalendar = watchCalendar({
    signal, date: () => date, paused: () => page.dataset.editing === 'true',
    loading: () => {
      busy.hidden = false;
      empty.hidden = true;
      busy.replaceChildren(el('p', { class: 'small muted', text: '正在读取课表…' }));
    },
    ready: rows => {
      events = rows;
      busy.hidden = true;
      paintTable();
    },
    failed: (error, retry) => {
      busy.hidden = false;
      busy.replaceChildren(el('p', { class: 'form-error', text: error.message }),
        el('button', { class: 'btn btn--sm', text: '重新读取课表', onClick: retry }));
    },
  });

  function select(value) {
    if (!validDay(value) || value === date) return;
    date = value;
    events = [];
    replaceRouteQuery({ date, slot: null });
    paint();
    refreshCalendar();
  }

  function paint() {
    dateField.value = date;
    currentDay.hidden = date === ymd();
    timetable.href = `#/timetable?date=${date}`;
    const saved = new Set(repo.listSchedules().filter(row => row.items.length).map(row => row.date));
    const choices = [...new Set([ymd(), date, ...saved])].sort().reverse();
    picker.setChoices(choices.map(value => [value, dayName(value)]), date);
    week.replaceChildren(weekdays(date, saved, value => {
      select(value);
      week.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    }));
    const schedule = repo.scheduleOn(date);
    const name = schedule?.title;
    const automatic = !name || [`${dayName(date)}的安排`, '今天的安排', '当天安排', '全天安排', `${date} 的安排`].includes(name);
    heading.textContent = automatic ? dayName(date) : name;
    heading.classList.toggle('visually-hidden', automatic);
    del.hidden = !schedule;
    overlap.hidden = !schedule?.overlap_approval;
    overlap.textContent = schedule?.overlap_approval ? `已保留重叠安排。${schedule.overlap_reason}` : '';
    paintTable();

    const planned = new Set(schedule?.items.map(item => item.todo_id));
    const unplanned = repo.listTodos().filter(todo => !todo.done && todo.due_date === date && !planned.has(todo.id));
    due.hidden = !unplanned.length;
    due.replaceChildren(el('h2', { text: `当天到期，尚未排时间（${unplanned.length}）` }));
    for (const todo of unplanned) due.append(el('div', { class: 'row row--between' }, [
      el('a', { text: todo.title, href: `#${todoPath(todo)}`, dataset: { navKey: `day:todo:${todo.id}` }, onClick: e => followLink(e, todoPath(todo)) }),
      el('button', { class: 'text-link', text: '排时间', 'aria-label': `给「${todo.title}」排时间`, onClick: () => edit(-1, todo) }),
    ]));
  }
  function paintTable(focusIndex = null) {
    const active = body.contains(document.activeElement) ? document.activeElement : null;
    const index = focusIndex ?? active?.dataset.scheduleItem;
    const key = active?.dataset.navKey;
    const located = body.querySelector('tr.is-located [data-schedule-item]')?.dataset.scheduleItem;
    const schedule = repo.scheduleOn(date);
    const hasRows = schedule?.items.length || events.length;
    empty.hidden = !!hasRows || !busy.hidden;
    body.replaceChildren();
    if (!hasRows) return;
    body.append(scheduleTable(schedule || { date, items: [] }, {
      events, interactive: !!schedule, onChange: (i, done) => toggle(schedule, i, done), onEdit: i => edit(i),
    }));
    markNow();
    if (located != null) body.querySelector(`[data-schedule-item="${located}"]`)?.closest('tr').classList.add('is-located');
    const focus = index != null ? body.querySelector(`[data-schedule-item="${index}"]`)
      : key && [...body.querySelectorAll('[data-nav-key]')].find(node => node.dataset.navKey === key);
    focus?.focus({ preventScroll: true });
  }
  function markNow() {
    const now = new Date();
    markScheduleNow(body.querySelector('.schedule-table'), date === ymd() ? now.getHours() * 60 + now.getMinutes() : null);
  }
  function edit(index = -1, todo = null) {
    if (page.dataset.editing === 'true') return;
    editSlot({ date, index, todo, onSaved: (day, removed, next) => {
      if (signal.aborted) { document.dispatchEvent(new Event('shixian:records-saved')); return; }
      body.querySelector('tr.is-located')?.classList.remove('is-located');
      replaceRouteQuery({ slot: null });
      if (date === day) { paint(); refreshCalendar(); }
      else select(day);
      const row = !removed && body.querySelector(`[data-schedule-item="${next}"]`)?.closest('tr');
      if (row) {
        row.classList.add('is-located');
        row.scrollIntoView({ block: 'nearest' });
      }
      (row ? row.querySelector('.slot-edit') : add).focus({ preventScroll: true });
      toast(removed ? '已移除安排' : '已保存安排', { reaction: removed ? null : 'hit' });
    } });
  }
  async function toggle(schedule, index, done) {
    if (page.dataset.editing === 'true') return;
    page.dataset.editing = 'true';
    const checkbox = body.querySelector(`[data-schedule-item="${index}"]`);
    checkbox.disabled = true;
    try {
      await repo.setScheduleItemDone(schedule.id, index, done, { expectedUpdatedAt: schedule.updated_at });
      if (signal.aborted) document.dispatchEvent(new Event('shixian:records-saved'));
      if (!signal.aborted && date === schedule.date) {
        const keep = document.activeElement === document.body || document.activeElement === checkbox;
        paint();
        showReaction(done ? 'cheer' : null);
        if (keep) body.querySelector(`[data-schedule-item="${index}"]`)?.focus({ preventScroll: true });
      }
    } catch (error) {
      await repo.load().catch(() => {});
      if (!signal.aborted) paint();
      toast(error.message);
    } finally { page.dataset.editing = 'false'; checkbox.disabled = false; }
  }
  async function remove() {
    const schedule = repo.scheduleOn(date);
    if (!schedule) return;
    const expectedRevision = repo.revision();
    const result = await confirmDialog({
      title: `删除 ${date} 的安排？`, message: '关联的事项、待办、进展和课表会保留。',
      confirmText: '删除', danger: true, onConfirm: async () => {
        await repo.deleteSchedule(schedule.id, { expectedRevision });
        return true;
      },
    });
    if (result && page.isConnected) { replaceRouteQuery({ slot: null }); paint(); picker.button.focus({ preventScroll: true }); }
  }
  const clock = setInterval(markNow, 30000);
  signal.addEventListener('abort', () => clearInterval(clock));
  paint();
  refreshCalendar();
  return page;
}
