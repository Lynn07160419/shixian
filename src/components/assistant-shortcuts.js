/** 只有用户明确点下「记待办」或具体时段才写入。撤销不覆盖之后的修改。 */
import { el } from '../dom.js';
import { ymd } from '../format.js';
import { toast } from '../ui.js';
import { followLink } from '../router.js';
import { remainingGaps } from '../planning.js';
import { timeOfDay } from '../schedule-data.js';
import { ensureScheduleAvailable } from '../study.js';
import * as repo from '../repo.js';

const refresh = () => document.dispatchEvent(new Event('shixian:records-saved'));

function saved(message, reaction, undo) {
  const expectedRevision = repo.revision();
  toast(message, { reaction, action: '撤销', duration: 6500, onAction: async () => {
    try {
      await undo(expectedRevision);
      refresh();
      toast('已撤销');
    } catch (error) { toast(error.message); }
  } });
  refresh();
}

const writing = new Set();
export async function rememberTodo(content) {
  const title = content.trim();
  if (!title || writing.has(title)) return;
  if (repo.listTodos().some(todo => !todo.done && todo.title === title)) return toast('已在待办清单里');
  writing.add(title);
  try {
    const todo = await repo.addTodo(null, title, null, { expectedRevision: repo.revision() });
    saved('已记到随手待办', 'ok', expectedRevision => repo.deleteTodo(todo.id, { expectedRevision }));
  } catch (error) { toast(error.message); }
  finally { writing.delete(title); }
}

export function scheduleSlotAction({ date, start, end }, todo) {
  if (![start, end].every(Number.isInteger) || start < 0 || end > 1440 || start >= end || date !== ymd()) return null;
  const time = `${timeOfDay(start)}–${timeOfDay(end)}`;
  const path = `/schedules?date=${date}`;
  if (repo.scheduleOn(date)?.items.some(row => row.todo_id === todo.id)) {
    return el('a', { href: '#' + path, class: 'answer-plan', text: '查看安排', onClick: event => followLink(event, path) });
  }
  const button = el('button', { class: 'answer-plan', text: `排入 ${time}`, onClick: insert });
  async function insert() {
    const key = `${date}/${todo.id}`;
    if (writing.has(key)) return;
    writing.add(key);
    button.disabled = true;
    try {
      await repo.load();
      const task = repo.getTodo(todo.id);
      if (!task || task.done || task.title !== todo.title || repo.getThread(task.thread_id)?.status === 'done') {
        throw new Error('待办有变化，请重新选择。');
      }
      const expectedRevision = repo.revision();
      const previous = repo.scheduleOn(date);
      if (previous?.items.some(row => row.todo_id === task.id)) return toast('今天已安排这项待办');
      const items = [...(previous?.items || []), { time, text: task.title, todo_id: task.id, done: false }];
      const draft = { date, title: previous?.title || '今天的安排', items };
      const result = await ensureScheduleAvailable(draft);
      const now = new Date();
      const gaps = remainingGaps(previous || { date, items: [] }, result.events, now.getHours() * 60 + now.getMinutes());
      if (!result.connected || ymd(now) !== date || !gaps?.some(([a, b]) => a <= start && b >= end)) {
        throw new Error('空档有变化，请重新选择。');
      }
      if (!button.isConnected) return;
      const record = await repo.saveSchedule(draft, { expectedRevision, expectedScheduleVersion: previous?.updated_at || null, manual: true });
      saved(`已排入 ${time}`, 'hit', revision => previous
        ? repo.saveSchedule(previous, { expectedRevision: revision, expectedScheduleVersion: record.updated_at, manual: true })
        : repo.deleteSchedule(record.id, { expectedRevision: revision }));
    } catch (error) { toast(error.message); }
    finally { writing.delete(key); button.disabled = false; }
  }
  return button;
}
