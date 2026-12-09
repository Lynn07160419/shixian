import { el } from '../dom.js';
import { go, replaceRouteQuery, followLink } from '../router.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { choiceMenu } from '../components/choice-menu.js';
import { scheduleTable, markScheduleNow } from '../components/schedule.js';
import { confirmDialog, toast } from '../ui.js';
import { setChatDraft } from '../assistant.js';
import * as repo from '../repo.js';
import { readTimetable } from '../study.js';
import { sharedMode } from '../sync.js';

let controller = null;
export function destroy() { controller?.abort(); controller = null; }

export async function render({ query = new URLSearchParams() } = {}) {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal;
  const page = el('div', { class: 'overview-page schedule-page' });
  const body = el('div');
  const busy = el('section', { class: 'schedule-busy', role: 'status', hidden: true });
  const requested = query.get('date');
  let calendarTicket = 0;
  let date = /^\d{4}-\d{2}-\d{2}$/.test(requested || '') ? requested : repo.todayYmd();
  const picker = choiceMenu({ label: '选择安排日期', choices: [], onSelect: (value) => {
    date = value;
    replaceRouteQuery({ date });
    paint();
  } });
  const dates = el('div', { class: 'schedule-dates' }, [el('span', { class: 'muted small', text: '日期' }), picker.node]);
  const timetable = sharedMode ? el('a', {
    class: 'btn btn--sm', text: '课表', dataset: { navKey: 'schedule:timetable' },
    onClick: (event) => followLink(event, `/timetable?date=${date}`),
  }) : null;
  page.append(topbar({ back: true, title: '安排表', actions: [timetable].filter(Boolean) }), dates, busy, body);

  function arrange() {
    setChatDraft(`${repo.scheduleOn(date) ? '帮我调整' : '帮我拟定'} ${date} 的完整全天安排表，把课程、值班和我的任务合在一张表里，按几点到几点做什么列清楚。`);
    go('/assistant');
  }
  function paint(focusIndex = null) {
    if (timetable) timetable.href = `#/timetable?date=${date}`;
    refreshTimetable(date);
    const schedules = repo.listSchedules();
    const choices = [...new Set([repo.todayYmd(), date, ...schedules.map((row) => row.date)])].sort().reverse();
    picker.setChoices(choices.map((value) => [value, value === repo.todayYmd() ? `${value} · 今天` : value]), date);
    body.replaceChildren();
    const schedule = repo.scheduleOn(date);
    if (!schedule) {
      body.append(el('p', { class: 'overview-empty', text: '这天还没有确认的任务安排。' }),
        el('button', { class: 'btn btn--primary', text: '和 AI 安排这一天', onClick: arrange }));
      return;
    }
    body.append(el('div', { class: 'schedule-heading' }, [
      el('h1', { text: schedule.title }),
      el('button', { class: 'btn btn--sm', text: '调整安排', onClick: arrange }),
    ]), scheduleTable(schedule, { interactive: true, onChange: (index, done) => toggle(schedule, index, done) }),
    el('button', { class: 'btn btn--sm btn--danger schedule-delete', text: '删除这天的安排', onClick: remove }));
    if (schedule.overlap_approval) body.append(el('p', { class: 'small muted', text: `已按你的要求保留重叠安排：${schedule.overlap_reason}` }));
    markNow();
    if (focusIndex !== null) body.querySelector(`[data-schedule-item="${focusIndex}"]`)?.focus({ preventScroll: true });
  }
  // 看今天的安排时，标出现在该做的那一行；每半分钟对一次表。
  function markNow() {
    const now = new Date();
    markScheduleNow(body.querySelector('.schedule-table'), date === repo.todayYmd() ? now.getHours() * 60 + now.getMinutes() : null);
  }
  async function refreshTimetable(selected) {
    const ticket = ++calendarTicket;
    busy.hidden = !sharedMode;
    busy.replaceChildren(el('p', { class: 'small muted', text: '正在读取课表…' }));
    try {
      const result = await readTimetable({ start: selected, end: selected });
      if (signal.aborted || date !== selected || ticket !== calendarTicket) return;
      busy.hidden = true;
      const schedule = repo.scheduleOn(selected);
      const previous = body.querySelector('.schedule-table');
      const active = previous?.contains(document.activeElement) ? document.activeElement : null;
      const item = active?.dataset.scheduleItem;
      const navKey = active?.dataset.navKey;
      const table = schedule ? scheduleTable(schedule, {
        events: result.events, interactive: true, onChange: (index, done) => toggle(schedule, index, done),
      }) : result.events.length ? scheduleTable({ date: selected, items: [] }, { events: result.events }) : null;
      if (table) {
        if (previous) previous.replaceWith(table);
        else body.prepend(table);
        markNow();
        const focus = item !== undefined ? table.querySelector(`[data-schedule-item="${item}"]`)
          : navKey ? [...table.querySelectorAll('[data-nav-key]')].find(node => node.dataset.navKey === navKey) : null;
        focus?.focus({ preventScroll: true });
      } else previous?.remove();
    } catch (error) {
      if (signal.aborted || date !== selected || ticket !== calendarTicket) return;
      busy.hidden = false;
      busy.replaceChildren(el('p', { class: 'form-error', text: error.message }),
        el('button', { class: 'btn btn--sm', text: '重新读取课表', onClick: () => refreshTimetable(date) }));
    }
  }
  async function toggle(schedule, index, done) {
    if (page.dataset.editing === 'true') return;
    page.dataset.editing = 'true';
    const checkbox = body.querySelector(`[data-schedule-item="${index}"]`);
    checkbox.disabled = true;
    try { await repo.setScheduleItemDone(schedule.id, index, done, { expectedUpdatedAt: schedule.updated_at }); if (page.isConnected) paint(index); }
    catch (error) { await repo.load().catch(() => {}); if (page.isConnected) paint(); toast(error.message); }
    finally { page.dataset.editing = 'false'; checkbox.disabled = false; }
  }
  async function remove() {
    const schedule = repo.scheduleOn(date);
    if (!schedule) return;
    const expectedRevision = repo.revision();
    const result = await confirmDialog({
      title: `删除 ${date} 的安排？`, message: '删除这份安排表，关联的事项、待办和进展会保留。',
      confirmText: '删除', danger: true, onConfirm: async () => {
        await repo.deleteSchedule(schedule.id, { expectedRevision });
        return true;
      },
    });
    if (result && page.isConnected) { paint(); picker.button.focus({ preventScroll: true }); }
  }
  // 课表在另一平台修改，不会产生事线记录的修订通知。
  const refreshOnReturn = () => {
    if (document.visibilityState !== 'hidden' && page.dataset.editing !== 'true') refreshTimetable(date);
  };
  window.addEventListener('focus', refreshOnReturn, { signal });
  const clock = setInterval(markNow, 30000);
  signal.addEventListener('abort', () => clearInterval(clock));
  window.addEventListener('pageshow', refreshOnReturn, { signal });
  document.addEventListener('visibilitychange', refreshOnReturn, { signal });
  paint();
  bindStickyTopbar(page);
  return page;
}
