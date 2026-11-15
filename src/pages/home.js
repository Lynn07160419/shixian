/** 首页录入、独立待办与主事项总览。 */
import { el, icon, isComposing } from '../dom.js';
import { go, replaceRouteQuery, attentionPath } from '../router.js';
import { toast, sheet, focusItem } from '../ui.js';
import { dueLabel, dueTone, greeting, relative } from '../format.js';
import * as repo from '../repo.js';
import { composerCard } from '../components/composer.js';
import { bulkNewThreads } from '../components/bulk-new.js';
import { mergeThreadsDialog } from '../components/merge-threads.js';
import { confirmThreadsDeletion } from '../components/thread-delete.js';
import { taskMeter, statusMark } from '../components/work-map.js';
import { renderTodos } from '../components/todo-list.js';
import { topbar, homeNav, bindStickyTopbar } from '../components/topbar.js';

const hasStatus = (thread, status) => thread.status === status || thread.children.some((kid) => kid.status === status);
const FILTER_LABELS = {
  open: '在办事项',
  active: '推进中',
  waiting: '等回复',
  done: '已完结',
  all: '全部事项',
};
const EMPTY_FILTER_TEXT = {
  all: '还没有事项',
  open: '在办的事都告一段落了',
  active: '还没有推进中的事',
  waiting: '目前没有在等回复的事',
  done: '还没有已完结的事',
};

let closeFilterMenu = null;

export function destroy() {
  closeFilterMenu?.();
  closeFilterMenu = null;
}

export async function render({ query = new URLSearchParams() } = {}) {
  const page = el('div', { class: 'overview-page home-page' });
  const body = el('div');
  const quickTodos = el('section', { class: 'home-todos', 'aria-label': '首页待办' });
  const status = query.get('status');
  let filter = Object.hasOwn(FILTER_LABELS, status) ? status : 'open';
  let freshId = null;
  let selecting = false;
  const picks = new Set();
  let visible = [];
  const rows = new Map();
  const filters = createHomeFilter(filter, setFilter);
  closeFilterMenu = filters.close;
  const toggleSelect = el('button', {
    class: 'btn btn--sm home-multi', text: '多选', 'aria-expanded': 'false', onClick: () => {
      selecting = !selecting;
      picks.clear();
      paintProjects();
      (selecting ? selectAll : toggleSelect).focus({ preventScroll: true });
    },
  });
  const selectAll = el('button', { class: 'btn btn--sm btn--primary', onClick: () => {
    if (visible.every((thread) => picks.has(thread.id))) for (const thread of visible) picks.delete(thread.id);
    else for (const thread of visible) picks.add(thread.id);
    syncSelection();
  } });
  const tools = el('div', { class: 'home-batch-tools' }, [selectAll, toggleSelect]);
  const toolbar = el('div', { class: 'home-filters' }, [
    el('div', { class: 'home-filter-label' }, [el('span', { text: '显示' }), filters.node]), tools,
  ]);
  const list = el('div', { class: 'project-list', 'aria-label': '事项总览' });
  const count = el('span', { class: 'small faint grow', role: 'status' });
  const hint = el('p', { class: 'small muted batch-hint' });
  const deleteBtn = el('button', { class: 'btn btn--danger', text: '删除所选', 'aria-haspopup': 'dialog', onClick: deleteSelected });
  const mergeBtn = el('button', { class: 'btn btn--primary', text: '合并事项', 'aria-haspopup': 'dialog', onClick: mergeSelected });
  const batchBar = el('div', { class: 'batch-actions home-batch-actions' }, [count, deleteBtn, mergeBtn, hint]);
  body.append(toolbar, list, batchBar);
  const nav = homeNav();
  const summaryLine = el('p', { class: 'overview-hero__sub' });
  const create = createButton(afterCreate, openBulk);
  const hero = el('div', { class: 'overview-hero' }, [
    el('div', { class: 'grow' }, [el('h1', { class: 'record-title', text: '手头的事' }), summaryLine]),
    create,
  ]);
  const { node: composer, refreshTargets } = composerCard({
    onSaved: ({ todo } = {}) => {
      if (!page.isConnected) return;
      paint();
      if (todo?.thread_id === null) quickTodos.querySelector(`[data-todo-id="${todo.id}"]`)?.classList.add('is-located');
    },
  });
  page.append(topbar({ title: '事线', subtitle: greeting(), actions: [nav.node] }), hero, composer, quickTodos, body);
  bindStickyTopbar(page);

  function exitSelection() {
    selecting = false;
    picks.clear();
  }
  async function deleteSelected() {
    if (!picks.size || !await confirmThreadsDeletion([...picks]) || !page.isConnected) return;
    exitSelection();
    refreshTargets();
    paint();
    focusItem(list.querySelector('button.project__title') || (toolbar.hidden ? create : filters.button), { scroll: 'nearest', mark: false });
  }
  function mergeSelected() {
    const threads = [...picks].map(repo.getThread);
    if (threads.length < 2 || threads.some((thread) => !thread || thread.parent_id || thread.children.length)) return;
    mergeThreadsDialog(threads, afterMerge);
  }
  function afterCreate(thread) {
    exitSelection();
    freshId = thread?.id; setFilter(thread?.status === 'done' ? 'done' : 'open');
    const shown = freshId;
    setTimeout(() => { if (freshId === shown) freshId = null; }, 2200);
  }
  function openBulk() { bulkNewThreads({ onDone: () => afterCreate() }); }
  function afterMerge(thread) {
    if (!page.isConnected) return;
    refreshTargets();
    afterCreate(thread);
    focusItem(body.querySelector(`[data-nav-key="project:${thread.id}"]`), { scroll: 'nearest', mark: false });
  }
  function setFilter(value) {
    filter = value;
    replaceRouteQuery({ status: filter === 'open' ? null : filter });
    paint();
  }
  function afterTodoChange({ todoId, nextTodoId, operation }) {
    if (!page.isConnected) return;
    paint();
    const id = operation === 'complete' ? nextTodoId : todoId;
    const row = quickTodos.querySelector(`[data-todo-id="${id}"]`) || quickTodos.querySelector('[data-done="false"]');
    const control = operation === 'edit' ? 'button.todo__text' : '[role="checkbox"]';
    if (!focusItem(row, { control, scroll: 'nearest', mark: false })) {
      (quickTodos.querySelector('summary') || composer.querySelector('textarea')).focus({ preventScroll: true });
    }
  }
  function paint() {
    nav.updateInboxCount();
    const todos = repo.todosOfThread(null);
    const pendingTodos = todos.filter((todo) => !todo.done).length;
    const completedOpen = quickTodos.querySelector('.work-completed')?.open;
    quickTodos.hidden = !todos.length;
    quickTodos.replaceChildren();
    if (todos.length) {
      if (pendingTodos) quickTodos.appendChild(el('h2', { class: 'home-todos__heading', text: '待办' }));
      quickTodos.appendChild(renderTodos(null, { editing: true, onChange: afterTodoChange }));
      const completed = quickTodos.querySelector('.work-completed');
      if (completed && completedOpen) completed.open = true;
    }
    paintProjects(pendingTodos);
  }
  function paintProjects(pendingTodos = repo.todosOfThread(null).filter((todo) => !todo.done).length) {
    const all = repo.listThreads({ includeDone: true });
    const validIds = new Set(all.map((thread) => thread.id));
    for (const id of picks) if (!validIds.has(id)) picks.delete(id);
    const open = all.filter((t) => t.status !== 'done');
    const totalTodos = open.reduce((n, t) => n + t.open_todos, pendingTodos);
    visible = all.filter((t) => filter === 'all' || (filter === 'open' ? t.status !== 'done' : filter === 'done' ? t.status === 'done' : hasStatus(t, filter)));
    const summaries = {
      all: `${all.length} 件事项`,
      open: `${open.length} 件在办 · ${totalTodos} 项待办`,
      active: `${visible.length} 件推进中`,
      waiting: `${visible.length} 件有工作在等回复`,
      done: `${visible.length} 件已完结`,
    };
    summaryLine.textContent = visible.length ? summaries[filter] : filter === 'open' && pendingTodos ? `${pendingTodos} 项待办` : '';
    summaryLine.hidden = !summaryLine.textContent;
    toolbar.hidden = list.hidden = !all.length;
    list.replaceChildren();
    rows.clear();
    batchBar.hidden = !selecting || !all.length;
    if (!all.length) {
      filters.close();
      return;
    }

    filters.setValue(filter);
    toggleSelect.hidden = !visible.length && !selecting;
    toggleSelect.textContent = selecting ? '退出多选' : '多选';
    toggleSelect.setAttribute('aria-expanded', String(selecting));
    selectAll.hidden = !selecting || !visible.length;
    const reminders = filter === 'open' ? projectReminders() : new Map();
    if (reminders.size) {
      const priority = new Map([...reminders.keys()].map((id, index) => [id, index]));
      visible.sort((a, b) => (priority.get(a.id) ?? reminders.size) - (priority.get(b.id) ?? reminders.size));
    }
    list.classList.toggle('project-list--selecting', selecting);
    for (const thread of visible) {
      const row = project(thread, {
        filter, fresh: thread.id === freshId, reminder: reminders.get(thread.id),
        onPick: selecting ? () => {
          if (picks.has(thread.id)) picks.delete(thread.id);
          else picks.add(thread.id);
          syncSelection();
        } : null,
      });
      rows.set(thread.id, row);
      list.appendChild(row);
    }
    if (!visible.length) list.appendChild(el('div', { class: 'overview-empty', text: EMPTY_FILTER_TEXT[filter] }));
    if (selecting) syncSelection();
  }
  function syncSelection() {
    for (const [id, row] of rows) {
      const checked = picks.has(id);
      row.dataset.picked = String(checked);
      row.querySelector('.project__choice').setAttribute('aria-checked', String(checked));
    }
    selectAll.textContent = visible.every((thread) => picks.has(thread.id)) ? '取消全选' : '全选';
    const hidden = picks.size - visible.filter((thread) => picks.has(thread.id)).length;
    count.textContent = `已选 ${picks.size} 件${hidden ? `（${hidden} 件未显示）` : ''}`;
    const hasChildren = [...picks].some((id) => repo.getThread(id)?.children.length);
    deleteBtn.disabled = !picks.size;
    mergeBtn.disabled = picks.size < 2 || hasChildren;
    hint.textContent = hasChildren ? '有子事线的事项可以删除，不能参与合并。' : picks.size === 1 ? '再选一件就能合并。' : '';
    hint.hidden = !hint.textContent;
  }
  paint();
  return page;
}

function createHomeFilter(initialValue, onSelect) {
  const label = el('span');
  const trigger = el('button', {
    class: 'home-filter', type: 'button',
    'aria-haspopup': 'menu', 'aria-controls': 'home-filter-menu', 'aria-expanded': 'false',
    onClick: () => menu.hidden ? open() : close(true),
  }, [label, el('span', { class: 'home-filter__icon', html: icon.down, 'aria-hidden': 'true' })]);
  const options = Object.entries(FILTER_LABELS).map(([value, text]) => el('button', {
    type: 'button', class: 'home-filter-option', role: 'menuitemradio', tabIndex: -1, dataset: { status: value },
    onClick: (event) => {
      close(true);
      if (event.currentTarget.getAttribute('aria-checked') !== 'true') onSelect(value);
    },
  }, [text, el('span', { class: 'home-filter__icon', html: icon.check, 'aria-hidden': 'true' })]));
  const menu = el('div', {
    id: 'home-filter-menu', class: 'home-filter-menu', role: 'menu', hidden: true, 'aria-label': '显示哪些事项',
  }, options);
  const node = el('div', { class: 'home-filter-control', onKeydown: handleKey }, [trigger, menu]);

  function setValue(value) {
    label.textContent = FILTER_LABELS[value];
    trigger.setAttribute('aria-label', `显示：${label.textContent}`);
    for (const option of options) option.setAttribute('aria-checked', String(option.dataset.status === value));
  }

  function open() {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', dismissOutside, true);
    menu.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', dismissOutside, true);
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function dismissOutside(event) {
    if (!node.contains(event.target)) close();
  }

  function handleKey(event) {
    if (menu.hidden) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        open();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Tab') {
      close(true);
      return;
    }
    const index = options.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % options.length;
    if (event.key === 'ArrowUp') next = index < 1 ? options.length - 1 : index - 1;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = options.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    options[next].focus();
  }

  setValue(initialValue);
  return { node, button: trigger, setValue, close };
}

function project(thread, { filter, fresh, reminder, onPick }) {
  const path = reminder ? attentionPath(reminder) : `/thread/${thread.id}`;
  const label = reminder?.reason || dueLabel(thread.due_date);
  const tone = reminder?.tone || dueTone(thread.due_date);
  const root = el('article', {
    class: `project${fresh ? ' is-fresh' : ''}`, dataset: { threadId: String(thread.id), status: thread.status },
    'aria-label': thread.title,
  });
  root.appendChild(el('div', { class: 'project__head' }, [
    el('div', { class: 'grow' }, [
      el('h2', {}, [onPick ? el('button', {
        class: 'project__choice', role: 'checkbox', 'aria-checked': 'false', onClick: onPick,
      }, [
        el('span', { class: 'project__mark', html: icon.check, 'aria-hidden': 'true' }),
        el('span', { class: 'project__title', text: thread.title }),
      ]) : el('button', {
        class: 'project__title', text: thread.title, dataset: { navKey: `project:${thread.id}` },
        'aria-describedby': label ? `project-due-${thread.id}` : null,
        onClick: (event) => go(path, { from: event.currentTarget }),
      })]),
      el('div', { class: 'project__meta' }, [
        statusMark(thread),
        label ? el('span', { class: 'work-due', id: `project-due-${thread.id}`, dataset: { tone }, text: label }) : null,
        el('span', { text: thread.last_entry ? `${relative(thread.last_activity_at)}有进展` : '还没有进展记录' }),
        filter === 'waiting' && thread.status !== 'waiting' ? el('span', { text: '有工作在等回复' }) : null,
      ]),
    ]),
    onPick ? null : el('div', { class: 'project__aside' }, [taskMeter(thread)]),
  ]));
  return root;
}

function projectReminders() {
  // 分支的提醒汇总到所属主事项，同一件事只保留最紧急的一项。
  const reminders = new Map();
  for (const item of repo.attentionItems(Infinity)) {
    if (!item.thread) continue;
    const mainId = repo.parentOf(item.thread.id)?.id || item.thread.id;
    if (!reminders.has(mainId)) reminders.set(mainId, item);
  }
  return reminders;
}

/** 新建与批量共用一个入口，写入失败仍保留表单。 */
function createButton(onCreate, onBulk) {
  return el('button', { class: 'btn btn--primary', text: '新建事项', onClick: () => createDialog(onCreate, onBulk) });
}

function createDialog(onCreate, onBulk) {
  const input = el('input', { class: 'field', 'aria-label': '事项名称', placeholder: '这件事叫什么' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary grow', text: '建立', onClick: submit });
  let saving = false;
  const dialog = sheet({
    title: '新建事项',
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: close }), save]),
  });
  dialog.body.append(input, error, el('button', {
    class: 'text-link', text: '一次建多件', onClick: () => { dialog.close(); onBulk?.(); },
  }));
  async function submit() {
    if (saving) return;
    saving = true; save.disabled = true;
    try {
      const thread = await repo.createThread({ title: input.value });
      dialog.close(); onCreate?.(thread);
      toast(`已建「${thread.title}」`);
    } catch (err) { error.textContent = err.message; }
    finally { saving = false; save.disabled = false; }
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); submit(); }
  });
}

