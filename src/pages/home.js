/** 首页录入、独立待办与主事项总览。 */
import { el, icon } from '../dom.js';
import { go, replaceRouteQuery, attentionPath, queryId } from '../router.js';
import { toast, focusItem, confirmDialog } from '../ui.js';
import { dueLabel, dueTone, relative, truncate } from '../format.js';
import * as repo from '../repo.js';
import { composerCard } from '../components/composer.js';
import { choiceMenu, closeChoiceMenu } from '../components/choice-menu.js';
import { newProject } from '../components/new-project.js';
import { homeFace } from '../components/companion.js';
import { todayOverview } from '../components/today.js';
import { mergeThreadsDialog } from '../components/merge-threads.js';
import { confirmThreadsDeletion } from '../components/thread-delete.js';
import { taskMeter } from '../components/work-map.js';
import { pickWorkStatus } from '../components/work-status.js';
import { playCompletion, renderTodos } from '../components/todo-list.js';
import { topbar, homeNav, bindStickyTopbar } from '../components/topbar.js';

const hasStatus = (thread, status) => thread.status === status || thread.children.some((kid) => kid.status === status);
const FILTER_LABELS = {
  open: '在办事项',
  active: '推进中',
  waiting: '等回复',
  done: '已完结',
  all: '全部事项',
  attention: '需跟进',
};
const EMPTY_FILTER_TEXT = {
  attention: '今天没有到期、逾期或已等超过三天的事项',
  all: '还没有事项',
  open: '在办的事都告一段落了',
  active: '还没有推进中的事',
  waiting: '目前没有在等回复的事',
  done: '还没有已完结的事',
};

let controller;
export function destroy() { controller?.abort(); }
const ORDERS = { urgency: '提醒优先', recent: '最近进展', newest: '最新建立', title: '按名称' };

export function render({ query = new URLSearchParams() } = {}) {
  destroy();
  controller = new AbortController();
  const today = todayOverview(controller.signal);
  const page = el('div', { class: 'overview-page home-page' });
  const body = el('section', { class: 'home-projects', 'aria-label': '事项' });
  const quickTodos = el('section', { class: 'home-todos', 'aria-label': '首页待办' });
  const status = query.get('status');
  let filter = Object.hasOwn(FILTER_LABELS, status) ? status : 'open';
  let freshId = null;
  let selecting = false;
  const picks = new Set();
  let visible = [];
  const rows = new Map();
  const filters = choiceMenu({ label: '显示哪些事项', choices: Object.entries(FILTER_LABELS), value: filter, onSelect: setFilter });
  filters.button.classList.add('home-filter');
  const switchView = el('button', { class: 'home-switch', onClick: () => {
    setFilter(filter === 'done' ? 'open' : 'done');
    filters.button.focus({ preventScroll: true });
  } });
  let order = Object.hasOwn(ORDERS, query.get('order')) ? query.get('order') : 'urgency';
  const sort = choiceMenu({ label: '事项排序', choices: Object.entries(ORDERS), value: order, onSelect: key => {
    order = key;
    replaceRouteQuery({ order: order === 'urgency' ? null : order });
    paintProjects();
  } });
  sort.node.classList.add('home-sort');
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
  const tools = el('div', { class: 'home-batch-tools' }, [sort.node, selectAll, toggleSelect]);
  const toolbar = el('div', { class: 'home-filters' }, [
    el('div', { class: 'home-filter-label' }, [filters.node, switchView]), tools,
  ]);
  const list = el('div', { class: 'project-list', 'aria-label': '事项总览' });
  const count = el('span', { class: 'small faint grow', role: 'status' });
  const deleteBtn = el('button', { class: 'btn btn--danger', 'aria-label': '删除所选', 'aria-haspopup': 'dialog', onClick: deleteSelected },
    ['删除', el('span', { text: '所选' })]);
  const mergeBtn = el('button', { class: 'btn', 'aria-label': '合并事项', 'aria-haspopup': 'dialog', onClick: mergeSelected },
    ['合并', el('span', { text: '事项' })]);
  const completeBtn = el('button', { class: 'btn home-primary', text: '完结所选', onClick: () => complete([...picks]) });
  const batchBar = el('div', { class: 'batch-actions home-batch-actions', role: 'group', 'aria-label': '批量操作' },
    [count, deleteBtn, mergeBtn, completeBtn]);
  body.append(toolbar, list, batchBar);
  const nav = homeNav(controller.signal);
  const summaryLine = el('p', { class: 'overview-hero__sub', role: 'status' });
  const create = el('button', { class: 'btn home-primary', 'aria-haspopup': 'dialog',
    onClick: () => newProject(afterCreate) }, ['新建事项']);
  const hero = el('div', { class: 'overview-hero' }, [
    el('div', { class: 'visually-hidden' }, [el('h1', { class: 'record-title', text: '事项' }), summaryLine]), create,
  ]);
  const { node: composer, refreshTargets } = composerCard({
    onSaved: ({ todo } = {}) => {
      if (!page.isConnected) return;
      paint(todo ? 'ok' : 'wink');
      if (todo?.thread_id === null) showTodo(todo.id)?.classList.add('is-located');
    },
  });
  // 手机上往下翻列表后，输入框就离开了屏幕：拇指够不到顶部，记一笔要先翻回去。
  // 这时在右下角露出「记一笔」，一按就回到输入框并弹出键盘；输入框在屏幕上时它自动藏起。
  const capture = el('button', {
    class: 'capture-fab', type: 'button', 'aria-hidden': 'true', tabIndex: -1,
    onClick: () => {
      const box = composer.querySelector('textarea');
      if (!box) return;
      box.focus({ preventScroll: true }); // 在点按里同步聚焦，手机才会弹出键盘
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      composer.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
    },
  }, [el('span', { class: 'capture-fab__icon', html: icon.plus, 'aria-hidden': 'true' }), '记一笔']);
  if (typeof IntersectionObserver === 'function') {
    const watch = new IntersectionObserver(([entry]) => {
      if (!page.isConnected) { watch.disconnect(); return; }
      const shown = !entry.isIntersecting;
      capture.classList.toggle('is-shown', shown);
      capture.setAttribute('aria-hidden', String(!shown));
      capture.tabIndex = shown ? 0 : -1;
    });
    controller.signal.addEventListener('abort', () => watch.disconnect());
    requestAnimationFrame(() => { if (page.isConnected) watch.observe(composer); });
  }
  // 点下其他条目时，等点击完成再收起工具，否则列表上移，松手会点空。
  const { signal } = controller;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selecting && !body.inert && !document.querySelector('.sheet, [role="menu"]:not([hidden])')
        && !event.target.closest?.('input, textarea')) {
      toggleSelect.click();
    }
  }, { signal });
  composer.addEventListener('focusin', () => composer.classList.add('is-writing'), { signal });
  document.addEventListener('click', event => {
    if (!composer.contains(event.target) && !composer.matches(':focus-within') && !event.target.closest?.('.sheet')) {
      composer.classList.remove('is-writing');
    }
  }, { signal });
  today.node.append(quickTodos);
  page.append(topbar({ title: '事线', actions: [nav.node] }),
    el('div', { class: 'workspace' }, [el('div', { class: 'home-main' }, [el('div', { class: 'home-entry' }, [composer, hero]), body]), today.node]), capture);
  bindStickyTopbar(page);

  function exitSelection() {
    selecting = false;
    picks.clear();
  }
  // 一般直接完结，只有跨筛选选中了看不见的事项时，才先说清范围。
  async function complete(ids) {
    if (body.inert) return;
    const targets = ids.map(repo.getThread).filter(t => t && t.status !== 'done');
    if (!targets.length) return;
    const expectedRevision = repo.revision();
    const hidden = targets.filter(t => !rows.has(t.id));
    if (hidden.length && !await confirmDialog({
      title: `完结所选的 ${targets.length} 件事项？`,
      message: `其中 ${hidden.length} 件不在当前列表里。\n${hidden.map(t => t.title).join('、')}`,
      confirmText: '确认完结',
    })) return;
    if (!page.isConnected) return;
    const first = targets[0];
    const index = visible.findIndex(t => t.id === first.id);
    body.setAttribute('aria-busy', 'true');
    body.inert = true;
    let changes;
    try {
      changes = await repo.completeThreads(targets.map(t => t.id), { expectedRevision });
      const circle = !selecting && rows.get(first.id)?.querySelector('.project__finish');
      if (circle?.isConnected) await playCompletion(circle);
    } catch (error) {
      toast(error.message);
      // 另一台设备可能刚改过记录。多选时自动刷新暂停，主动取回最新列表再让用户重试。
      await repo.load().catch(() => {});
      if (page.isConnected && expectedRevision !== repo.revision()) {
        refreshTargets();
        paint();
      }
      return;
    } finally {
      body.inert = false;
      body.removeAttribute('aria-busy');
    }
    exitSelection();
    refreshAfterCompletion(first.id, index, 'cheer');
    const label = targets.length === 1 ? `「${truncate(first.title, 16)}」` : ` ${targets.length} 件事项`;
    const branches = targets.reduce((n, t) => n + t.children.filter(kid => kid.status !== 'done').length, 0);
    toast(`已完结${label}${branches ? `及 ${branches} 条子事线` : ''}`, {
      action: '撤销', duration: 10000, onAction: async () => {
        try {
          await repo.undoCompleteThread(changes);
          refreshAfterCompletion(first.id, index, 'wink');
          if (page.isConnected && rows.has(first.id)) {
            for (const t of targets) rows.get(t.id)?.classList.add('is-fresh');
          } else toast('已恢复原状态');
        } catch (error) { toast(error.message); }
      },
    });
  }
  function refreshAfterCompletion(id, index, reaction) {
    if (!page.isConnected) { document.dispatchEvent(new Event('shixian:records-saved')); return; }
    refreshTargets();
    paintProjects(reaction);
    const row = rows.get(id) || rows.get(visible[Math.min(index, visible.length - 1)]?.id);
    focusItem(row?.querySelector('h2 button') || filters.button, { scroll: 'nearest', mark: false });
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
    if (!page.isConnected) { document.dispatchEvent(new Event('shixian:records-saved')); return; }
    exitSelection();
    freshId = thread?.id; setFilter(thread?.status === 'done' ? 'done' : 'open');
    const shown = freshId;
    setTimeout(() => { if (freshId === shown) freshId = null; }, 2200);
  }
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
  let undoToast = null;
  function showTodo(id) {
    const row = quickTodos.querySelector(`[data-todo-id="${id}"]`);
    if (row && !row.getClientRects().length && quickTodos.classList.contains('is-folded')) {
      quickTodos.querySelector('.quick-expand')?.click();
    }
    return row;
  }
  function afterTodoChange({ todoId, todoTitle, nextTodoId, operation }) {
    if (!page.isConnected) { document.dispatchEvent(new Event('shixian:records-saved')); return; }
    paint(operation === 'complete' ? (nextTodoId ? 'cheer' : 'sing') : null);
    // 和详情页一样：勾掉之后给一次反悔的机会。
    if (operation === 'complete') {
      undoToast?.();
      undoToast = toast(`已完成「${todoTitle}」`, {
        action: '撤销', duration: 6500, onAction: async () => {
          try {
            await repo.updateTodo(todoId, { done: false });
            if (page.isConnected) afterTodoChange({ todoId, operation: 'reopen' });
            else document.dispatchEvent(new Event('shixian:records-saved'));
          } catch (error) { toast(error.message); }
        },
      });
    }
    const id = operation === 'complete' ? nextTodoId : todoId;
    const row = showTodo(id) || quickTodos.querySelector('[data-done="false"]');
    const control = operation === 'edit' ? 'button.todo__text' : '[role="checkbox"]';
    if (!focusItem(row, { control, scroll: 'nearest', mark: false })) {
      (quickTodos.querySelector('summary') || composer.querySelector('textarea')).focus({ preventScroll: true });
    }
  }
  function afterStatusChange() {
    if (!page.isConnected) return;
    const focus = document.activeElement;
    const threadId = Number(focus?.closest('.project')?.dataset.threadId);
    const index = visible.findIndex((thread) => thread.id === threadId);
    const wasStatus = focus?.closest('.work-status-menu');
    paintProjects();
    if (index < 0) return;
    const row = rows.get(threadId);
    const adjacent = rows.get(visible[Math.min(index, visible.length - 1)]?.id);
    const next = (wasStatus && row?.querySelector('.work-status--picker'))
      || (row || adjacent)?.querySelector('h2 button') || filters.button;
    focusItem(next, { scroll: 'nearest', mark: false });
  }
  let expanded = !!queryId(query, 'todo');
  function paint(reaction) {
    nav.updateInboxCount();
    const todos = repo.todosOfThread(null);
    const pendingTodos = todos.filter((todo) => !todo.done).length;
    const completedOpen = quickTodos.querySelector('.work-completed')?.open;
    quickTodos.hidden = !todos.length;
    quickTodos.classList.remove('is-folded');
    quickTodos.replaceChildren();
    if (todos.length) {
      quickTodos.appendChild(renderTodos(null, { editing: true, onChange: afterTodoChange }));
      const completed = quickTodos.querySelector('.work-completed');
      if (completed) {
        completed.open = !!completedOpen;
        const summary = completed.querySelector('summary');
        const updateLabel = () => {
          summary.textContent = completed.open ? '收起已完成' : `查看已完成（${todos.length - pendingTodos}）`;
        };
        completed.addEventListener('toggle', updateLabel);
        updateLabel();
      }
      if (pendingTodos > 3) {
        const more = el('button', { class: 'text-link quick-expand', onClick: () => { expanded = !expanded; sync(); } });
        function sync() {
          quickTodos.classList.toggle('is-folded', !expanded);
          more.textContent = expanded ? '收起' : `还有 ${pendingTodos - 3} 项`;
          more.setAttribute('aria-expanded', String(expanded));
        }
        sync();
        quickTodos.append(more);
      }
    }
    paintProjects(reaction);
  }
  function paintProjects(reaction) {
    today.paint();
    const all = repo.listThreads({ includeDone: true });
    const validIds = new Set(all.map((thread) => thread.id));
    for (const id of picks) if (!validIds.has(id)) picks.delete(id);
    if (!all.length) exitSelection();
    list.classList.toggle('project-list--selecting', selecting);
    const open = all.filter((t) => t.status !== 'done');
    const totalTodos = repo.listTodos().filter(todo => !todo.done).length;
    const reminders = projectReminders();
    nav.buddy?.show(homeFace({ filter, selecting, urgent: reminders.size, pending: totalTodos }), reaction);
    visible = all.filter((t) => filter === 'all' || (filter === 'open' ? t.status !== 'done' : filter === 'done' ? t.status === 'done' : filter === 'attention' ? reminders.has(t.id) : hasStatus(t, filter)));
    const summaries = {
      attention: `${visible.length} 件需跟进`,
      all: `${all.length} 件事项`,
      open: `${open.length} 件在办 · ${totalTodos} 项待办`,
      active: `${visible.length} 件推进中`,
      waiting: `${visible.length} 件有工作在等回复`,
      done: `${visible.length} 件已完结`,
    };
    summaryLine.textContent = visible.length ? summaries[filter] : filter === 'open' && totalTodos ? `${totalTodos} 项待办` : '';
    summaryLine.hidden = !summaryLine.textContent;
    toolbar.hidden = list.hidden = !all.length;
    if (list.querySelector('.work-status--picker[aria-expanded="true"]')) closeChoiceMenu();
    list.replaceChildren();
    rows.clear();
    batchBar.hidden = !selecting || !all.length;
    if (!all.length) {
      filters.close();
      return;
    }

    filters.setValue(filter);
    switchView.hidden = selecting || (filter !== 'done' && all.length === open.length);
    switchView.textContent = filter === 'done' ? FILTER_LABELS.open : FILTER_LABELS.done;
    switchView.classList.toggle('home-switch--open', filter === 'done');
    toggleSelect.hidden = !visible.length && !selecting;
    toggleSelect.textContent = selecting ? '退出多选' : '多选';
    toggleSelect.setAttribute('aria-expanded', String(selecting));
    selectAll.hidden = !selecting || !visible.length;
    sort.node.hidden = selecting;
    if (order === 'title') visible.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    else if (order === 'recent') visible.sort((a, b) => (b.last_entry?.occurred_at || '').localeCompare(a.last_entry?.occurred_at || ''));
    else if (order === 'newest') visible.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
    else if (reminders.size) {
      const priority = new Map([...reminders.keys()].map((id, index) => [id, index]));
      visible.sort((a, b) => (priority.get(a.id) ?? reminders.size) - (priority.get(b.id) ?? reminders.size));
    }
    for (const thread of visible) {
      const row = project(thread, {
        filter, showRecent: order === 'recent', fresh: thread.id === freshId, reminder: ['open', 'attention'].includes(filter) ? reminders.get(thread.id) : null,
        onStatusChange: !selecting && !thread.children.length ? afterStatusChange : null,
        onComplete: !selecting && thread.status !== 'done' ? () => complete([thread.id]) : null,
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
    count.textContent = `已选 ${picks.size} 件`;
    if (hidden) count.append(el('span', { text: `${hidden} 件未显示` }));
    const selected = [...picks].map(repo.getThread);
    const hasChildren = selected.some(t => t.children.length);
    deleteBtn.disabled = !picks.size;
    mergeBtn.disabled = picks.size < 2 || hasChildren;
    mergeBtn.title = hasChildren ? '有子事线的事项不能合并' : '合并两件或更多独立事项';
    completeBtn.disabled = !selected.some(t => t.status !== 'done');
  }
  paint();
  return page;
}

function project(thread, { filter, showRecent, fresh, reminder, onPick, onStatusChange, onComplete }) {
  const path = reminder ? attentionPath(reminder) : `/thread/${thread.id}`;
  const done = thread.status === 'done';
  const label = done ? '' : reminder?.reason || dueLabel(thread.due_date);
  const tone = reminder?.tone || dueTone(thread.due_date);
  const root = el('article', {
    class: `project${fresh ? ' is-fresh' : ''}`, dataset: { threadId: String(thread.id), status: thread.status },
    'aria-label': thread.title,
  });
  const picker = onStatusChange ? pickWorkStatus(thread, onStatusChange, onComplete) : null;
  const title = onPick ? el('button', {
    class: 'project__choice', role: 'checkbox', 'aria-checked': 'false', onClick: onPick,
  }, [
    el('span', { class: 'project__mark', html: icon.check, 'aria-hidden': 'true' }),
    el('span', { class: 'project__title', text: thread.title }),
  ]) : el('button', {
    class: 'project__title', text: thread.title, dataset: { navKey: `project:${thread.id}` },
    'aria-describedby': label ? `project-due-${thread.id}` : null,
    onClick: (event) => go(path, { from: event.currentTarget }),
  });
  if (picker) {
    const trigger = picker.querySelector('button');
    trigger.title = trigger.getAttribute('aria-label');
    title.addEventListener('contextmenu', event => {
      event.preventDefault();
      trigger.click();
    });
  }
  root.appendChild(el('div', { class: 'project__head' }, [
    onPick ? null : projectCircle(thread, picker, onComplete),
    el('div', { class: 'project__main' }, [
      el('div', { class: 'project__name' }, [el('h2', {}, [title]), done ? null : picker]),
      el('div', { class: 'project__meta' }, [
        thread.status === 'waiting' && !reminder && filter !== 'waiting'
          ? el('span', { class: 'project__waiting', text: '等回复' }) : null,
        done && onPick && filter === 'all' ? el('span', { text: '已完结' }) : null,
        label ? el('span', { class: 'work-due', id: `project-due-${thread.id}`, dataset: { tone }, text: label }) : null,
        showRecent && thread.last_entry ? el('span', { text: relative(thread.last_activity_at) }) : null,
        filter === 'waiting' && thread.status !== 'waiting' ? el('span', { text: '有工作在等回复' }) : null,
      ]),
    ]),
    taskMeter(thread),
  ]));
  return root;
}

function projectCircle(thread, picker, onComplete) {
  const ring = el('span', { class: 'project__ring', html: icon.check, 'aria-hidden': 'true' });
  if (onComplete) {
    return el('button', {
      class: 'project__circle project__finish', type: 'button', role: 'checkbox', 'aria-checked': 'false',
      'aria-label': `完结「${thread.title}」${thread.children.length ? '及其子事线' : ''}`,
      title: thread.children.length ? '同时完结子事线，保留待办和进展' : '完结事项，保留待办和进展',
      onClick: onComplete,
    }, [ring]);
  }
  // 独立事项的勾号仍能打开状态菜单。主事项的状态由分支汇总。
  if (picker) {
    picker.classList.add('project__circle');
    picker.querySelector('button').append(ring);
    return picker;
  }
  return el('span', { class: 'project__circle', role: 'img', 'aria-label': '已完结' }, [ring]);
}

function projectReminders() {
  // 分支的提醒汇总到所属主事项，同一件事只保留最紧急的一项。
  const reminders = new Map();
  const counts = new Map();
  const today = repo.todayYmd();
  for (const todo of repo.dueTodos(Infinity)) {
    if (!todo.thread) continue;
    const mainId = repo.parentOf(todo.thread.id)?.id || todo.thread.id;
    const count = counts.get(mainId) || { overdue: 0, today: 0 };
    count[todo.due_date < today ? 'overdue' : 'today']++;
    counts.set(mainId, count);
  }
  for (const item of repo.attentionItems(Infinity)) {
    if (!item.thread) continue;
    const mainId = repo.parentOf(item.thread.id)?.id || item.thread.id;
    if (!reminders.has(mainId)) reminders.set(mainId, item);
  }
  for (const [id, item] of reminders) {
    if (item.kind !== 'todo') continue;
    const count = counts.get(id);
    const reason = count.overdue ? `${count.overdue} 项待办逾期` : `${count.today} 项待办今天到期`;
    reminders.set(id, { ...item, reason });
  }
  return reminders;
}
