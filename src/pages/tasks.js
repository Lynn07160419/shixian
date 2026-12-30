/** 按截止日跨事项处理待办。改期、勾选和排时间都操作同一条记录。 */
import { el, glyph } from '../dom.js';
import { go, followLink, replaceRouteQuery, todoPath, schedulePath } from '../router.js';
import { focusItem, toast } from '../ui.js';
import { dueLabel, momentLabel, shortDate, ymd } from '../format.js';
import { groupTasks } from '../planning.js';
import { timeRange } from '../schedule-data.js';
import { topbar } from '../components/topbar.js';
import { editTodo, newTodoDialog, todoCheckbox, ownerLabel } from '../components/todo-list.js';
import { rescheduleTasks } from '../components/reschedule.js';
import { editSlot } from '../components/slot-editor.js';
import { askAssistant, scheduleQuestion } from '../components/ask.js';
import { sharedMode } from '../sync.js';
import * as repo from '../repo.js';

const sections = {
  overdue: '已逾期', today: '今天到期', soon: '未来 7 天', later: '更晚', undated: '没有截止日', done: '已完成',
};
const views = {
  open: ['未完成', ['overdue', 'today', 'soon', 'later', 'undated']],
  today: ['截至今天', ['overdue', 'today']],
  soon: ['未来 7 天', ['soon']],
  done: ['已完成', ['done']],
};

export function render({ query = new URLSearchParams() } = {}) {
  const page = el('div', { class: 'overview-page task-page' });
  let filter = Object.hasOwn(views, query.get('view')) ? query.get('view') : 'open';
  const body = el('div');
  const summary = el('p', { class: 'overview-hero__sub', role: 'status' });
  const search = el('input', {
    type: 'search', class: 'task-search', value: query.get('q') || '', placeholder: '筛选待办或事项',
    'aria-label': '筛选待办或所属事项', dataset: { navKey: 'tasks:search' },
    onInput: e => { if (!e.isComposing) paint(true); },
    onCompositionend: () => paint(true),
  });
  const tabs = el('nav', { class: 'view-tabs', 'aria-label': '待办范围' }, Object.entries(views).map(([key, [label]]) =>
    el('button', { class: 'view-tab', text: label, value: key, dataset: { navKey: `tasks:${key}` },
      onClick: () => { filter = key; paint(true); } })));
  const add = el('button', { class: 'btn action', 'aria-haspopup': 'dialog',
    onClick: () => newTodoDialog(changed, filter === 'today' ? ymd() : null) }, ['添加待办']);
  let shown = [];
  const plan = el('button', { class: 'text-link task-plan-filter', text: '帮我排时间',
    onClick: () => askAssistant(scheduleQuestion(shown), { intent: 'plan', label: `给这 ${shown.length} 项排时间`, source: { todos: shown.map(row => row.id) } }) });
  const batch = el('button', { class: 'btn btn--sm', text: '批量改期', 'aria-haspopup': 'dialog',
    onClick: () => rescheduleTasks(shown, () => {
      if (page.isConnected) paint();
      else document.dispatchEvent(new Event('shixian:records-saved'));
    }) });
  page.append(topbar({ back: true, title: '', actions: [batch, el('a', {
    class: 'btn btn--sm', href: '#/schedules', onClick: e => followLink(e, '/schedules'),
  }, [glyph('calendar'), '安排表'])] }),
  el('div', { class: 'overview-hero' }, [
    el('div', { class: 'grow' }, [el('h1', { class: 'record-title', text: '待办清单' }), summary]), add,
  ]), tabs, el('div', { class: 'task-filter' }, [
    el('div', { class: 'task-find' }, [glyph('search'), search]), plan,
  ]), body);

  function paint(updateUrl = false) {
    if (updateUrl) replaceRouteQuery({ view: filter === 'open' ? null : filter, q: search.value || null });
    for (const button of tabs.children) button.setAttribute('aria-pressed', String(filter === button.value));
    const needle = search.value.trim().toLowerCase();
    const todos = repo.listTodos().filter(todo => !needle ||
      `${todo.title} ${ownerLabel(todo.thread_id)}`.toLowerCase().includes(needle));
    const today = ymd();
    const groups = groupTasks(todos, today);
    const planned = new Map();
    for (const schedule of repo.listSchedules()) {
      if (schedule.date < today) break;
      for (const [index, item] of schedule.items.entries()) {
        if (!item.todo_id) continue;
        const earlier = planned.get(item.todo_id);
        const start = timeRange(item.time)?.[0] ?? Infinity;
        if (earlier?.date === schedule.date && earlier.start <= start) continue;
        planned.set(item.todo_id, { date: schedule.date, time: item.time, index, start });
      }
    }
    shown = views[filter][1].flatMap(key => groups[key]);
    const count = shown.length;
    plan.hidden = !sharedMode || !count || filter === 'done';
    plan.title = `让助手给筛选出的 ${count} 项待办排时间`;
    batch.hidden = filter === 'done' || count < 2;
    const overdue = groups.overdue.length;
    summary.hidden = !needle;
    summary.textContent = `${needle ? '找到 ' : ''}${count} 项${overdue && views[filter][1].includes('overdue') ? `，${overdue} 项已逾期` : ''}`;
    body.replaceChildren();
    for (const key of views[filter][1]) {
      const items = groups[key];
      if (!items.length) continue;
      const section = el('section', { class: 'task-group', dataset: { group: key } }, [
        el('h2', {}, [sections[key], el('span', { text: items.length })]),
      ]);
      for (const todo of items) section.append(taskRow(todo, planned.get(todo.id)));
      body.append(section);
    }
    if (!count) {
      const message = needle ? '没有匹配的待办' : {
        today: '今天到期和逾期的待办都处理完了', soon: '接下来 7 天没有到期的待办',
        open: '暂时没有未完成的待办', done: '还没有勾掉的待办',
      }[filter];
      const clear = el('button', { class: 'text-link', text: needle ? '清空筛选' : '查看未完成的待办',
        onClick: () => {
          if (needle) search.value = '';
          else filter = 'open';
          paint(true); search.focus();
        } });
      body.append(el('div', { class: 'overview-empty' }, [el('p', { text: message }), needle || filter !== 'open' ? clear : null]));
    }
  }

  function taskRow(todo, slot) {
    const checkbox = todoCheckbox(todo, changed);
    checkbox.dataset.navKey = `tasks:check:${todo.id}`;
    const origin = ownerLabel(todo.thread_id);
    const path = todoPath(todo);
    const when = todo.done ? (todo.done_at ? `${momentLabel(todo.done_at)} 完成` : '已完成') : todo.due_date === ymd() ? '' : dueLabel(todo.due_date);
    const plan = slot ? el('a', {
      class: 'task-plan', text: slot.date === ymd() ? '今天已排' : `${shortDate(slot.date)} 已排`, href: '#' + schedulePath(slot),
      title: `${slot.date} ${slot.time}`, dataset: { navKey: `tasks:day:${todo.id}` }, onClick: e => followLink(e, schedulePath(slot)),
    }) : el('button', {
      class: 'task-plan', 'aria-label': `给「${todo.title}」排时间`, 'aria-haspopup': 'dialog',
      onClick: () => editSlot({ date: ymd(), todo, onSaved: (day, removed, index) => {
        if (page.isConnected) changed({ todoId: todo.id });
        else document.dispatchEvent(new Event('shixian:records-saved'));
        toast(`已排到 ${shortDate(day)}`, { reaction: 'hit', action: '查看安排', onAction: () => go(schedulePath({ date: day, index })) });
      } }),
    }, ['排时间']);
    return el('article', { class: 'task-row todo', dataset: { todoId: todo.id, done: String(todo.done) } }, [
      checkbox,
      el('div', { class: 'task-copy' }, [
        el('button', { class: 'todo__text', text: todo.title, onClick: () => editTodo(todo, changed), 'aria-haspopup': 'dialog' }),
        el('div', { class: 'task-origin' }, [
          el('a', { href: `#${path}`, text: origin, dataset: { navKey: `tasks:owner:${todo.id}` }, onClick: e => followLink(e, path) }),
          when ? el('span', { text: when, title: todo.due_date || '' }) : null,
        ]),
      ]),
      todo.done ? null : plan,
    ]);
  }

  function changed({ todoId, operation, todoTitle, reaction }) {
    if (!page.isConnected) {
      document.dispatchEvent(new Event('shixian:records-saved'));
      return;
    }
    const rows = [...body.querySelectorAll('.task-row')];
    const index = rows.findIndex(row => Number(row.dataset.todoId) === todoId);
    const created = operation === 'create';
    paint();
    const target = () => body.querySelector(`[data-todo-id="${todoId}"]`);
    if (created && !target()) { filter = 'open'; search.value = ''; paint(true); }
    const next = body.querySelectorAll('.task-row');
    const row = target() || next[Math.min(index, next.length - 1)];
    if (!focusItem(row, { control: created || operation === 'edit' ? 'button.todo__text' : '[role="checkbox"]',
      scroll: 'nearest', mark: created || operation === 'edit' })) tabs.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    if (operation === 'complete') toast(`已完成「${todoTitle}」`, {
      reaction, action: '撤销', duration: 6500, onAction: async () => {
        try { await repo.updateTodo(todoId, { done: false }); changed({ todoId }); }
        catch (err) { toast(err.message); }
      },
    });
  }
  paint();
  return page;
}
