/** 事线详情：状态、截止、待办、进展时间线。 */

import { el, glyph, isComposing } from '../dom.js';
import { go, queryId, replaceRouteQuery, attentionPath } from '../router.js';
import { toast, showReaction, confirmDialog, sheet, nextGeneration, focusItem } from '../ui.js';
import { dueLabel, dueTone, relative, ymd, daysBetween } from '../format.js';
import * as repo from '../repo.js';
import { threadComposer } from '../components/composer.js';
import { choiceMenu, closeChoiceMenu } from '../components/choice-menu.js';
import { renderTimeline } from '../components/timeline.js';
import { sharedMode } from '../sync.js';
import { askAssistant } from '../components/ask.js';
import { addTodoDialog, renderTodos, todoProgress } from '../components/todo-list.js';
import { createBranch } from '../components/branch-list.js';
import { confirmThreadDeletion } from '../components/thread-delete.js';
import { renderWorkMap, taskMeter, statusMark } from '../components/work-map.js';
import { editWorkStatus, pickWorkStatus } from '../components/work-status.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { getInfoDraft, saveInfoDraft } from '../drafts.js';

let teardown = null;
let editingId = null;

function pendingInfo(thread) {
  const key = `${thread.id}:${thread.created_at}`;
  const stored = getInfoDraft(key);
  const current = { title: thread.title, due_date: thread.due_date || '', counterpart: thread.counterpart || '' };
  const draft = Object.fromEntries(Object.entries(stored).filter(([field, value]) => value.trim() !== current[field]));
  if (Object.keys(draft).length !== Object.keys(stored).length) saveInfoDraft(key, draft);
  return draft;
}

export function destroy({ next, params } = {}) {
  teardown?.();
  teardown = null;
  const destination = next === 'thread' ? Number(params?.[0]) : null;
  const related = editingId && destination && (destination === editingId
    || repo.parentOf(destination)?.id === editingId || repo.parentOf(editingId)?.id === destination);
  editingId = related ? destination : null;
}
export async function render({ params, query = new URLSearchParams() }) {
  const id = Number(params[0]);
  const thread = repo.getThread(id);

  if (!thread) {
    return el('div', {}, [
      topbar({ back: true, title: '事线' }),
      el('div', { class: 'empty' }, [
        el('div', { class: 'empty__title', text: '这条事线不在了' }),
      ]),
    ]);
  }

  const page = el('div', { class: 'overview-page detail-page' });
  const body = el('div');
  const head = el('div');
  const editor = el('section', { class: 'detail-editor', id: 'detail-editor', 'aria-label': '编辑事项' });
  const content = el('div');
  const view = params[1] || 'overview';
  const expanded = new Set();
  const agenda = { expanded: new Set() };
  const expandedEntries = new Set();
  const locatedEntry = queryId(query, 'entry');
  if (locatedEntry) expandedEntries.add(locatedEntry);
  let recordFilter = query.get('filter') || 'all';
  let locatedTodo = queryId(query, 'todo');
  if (locatedTodo) agenda.expanded.add(locatedTodo);

  const savedDraft = pendingInfo(thread);
  let editing = editingId === id || Object.keys(savedDraft).length > 0;
  if (editing) editingId = id;
  let savingInfo = false;
  let submitInfo = null;
  let completionToast = null;
  const editButton = el('button', {
    class: 'btn edit-toggle', text: '编辑事项',
    'aria-controls': editor.id, 'aria-expanded': 'false',
    onClick: toggleEditing,
  });
  const ask = el('button', {
    class: 'btn btn--sm ask-thread', onClick: () => {
      const title = repo.getThread(id)?.title;
      askAssistant(`「${title}」最近进展如何？下一步做什么？`, { source: { thread: id } });
    },
  }, ['问助手']);
  const bar = topbar({
    back: true, title: '', actions: sharedMode ? [ask, editButton] : [editButton],
    backFallback: () => {
      const parent = repo.parentOf(id);
      return parent ? `/thread/${parent.id}` : '/';
    },
  });
  const barTitle = bar.querySelector('.topbar__brand');
  const tabs = el('nav', { class: 'view-tabs detail-tabs', 'aria-label': '事项视图' }, [
    ['overview', '总览'], ['records', '进展'], ['todos', '待办'],
  ].map(([value, label]) => el('button', {
    class: 'view-tab', 'aria-pressed': String(view === value), dataset: { navKey: `view:${value}` },
    text: label,
    onClick: () => { if (view !== value) go(`/thread/${id}${value === 'overview' ? '' : `/${value}`}`, { replace: true }); },
  })));
  const composer = view === 'overview' ? null : threadComposer(thread, {
    kind: view === 'todos' ? 'todo' : 'progress',
    onSaved: ({ entry, threadIds, todo }) => {
      if (!page.isConnected) return;
      if (entry && recordFilter !== 'all' && !threadIds.includes(Number(recordFilter))) {
        recordFilter = String(threadIds[0]);
        replaceRouteQuery({ filter: recordFilter, entry: null, attachment: null });
      }
      paint();
      const selector = entry ? `[data-entry-id="${entry.id}"]` : `[data-todo-id="${todo.id}"]`;
      content.querySelector(selector)?.classList.add('is-located');
    },
  });
  const viewBar = el('div', { class: 'detail-views' }, [tabs]);
  body.append(head, editor, viewBar);
  if (composer) body.appendChild(composer.node);
  body.appendChild(content);
  page.append(bar, body);

  // 大标题滚出视野后，把名字接到顶栏上，免得失去上下文
  const onScroll = () => {
    const h1 = page.querySelector('h1');
    if (!h1 || !h1.isConnected) return; // 还没挂到页面上时 rect 全是 0，会误判
    const showName = h1.getBoundingClientRect().bottom < 52;
    barTitle.textContent = showName ? h1.textContent : '';
    barTitle.classList.toggle('topbar__brand--clip', showName);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  teardown = () => {
    window.removeEventListener('scroll', onScroll);
    completionToast?.();
  };

  async function toggleEditing() {
    if (savingInfo) return;
    if (editing && editor.querySelector('.detail-editor__info[data-dirty="true"]')) {
      if (!await submitInfo() || !page.isConnected) return;
    }
    const top = bar.getBoundingClientRect().bottom;
    const visible = [...body.querySelectorAll('[data-todo-id], [data-entry-id], [data-attachment-id], .work-lane__link')].filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > top && rect.top < window.innerHeight;
    });
    const located = visible.find((node) => node.classList.contains('is-located'));
    const anchor = located || (window.scrollY > bar.offsetHeight ? visible[0] : null);
    const key = anchor && ['data-todo-id', 'data-entry-id', 'data-attachment-id', 'data-nav-key'].find((name) => anchor.hasAttribute(name));
    const offset = anchor?.getBoundingClientRect().top;
    editing = !editing;
    editingId = editing ? id : null;
    paint();
    const kept = key && body.querySelector(`[${key}="${CSS.escape(anchor.getAttribute(key))}"]`);
    if (!kept) {
      if (!editing) editButton.focus({ preventScroll: true });
      return;
    }
    if (located) {
      focusItem(kept, {
        control: editing && key === 'data-todo-id' ? 'button.todo__text, button.work-todo__text'
          : editing && key === 'data-entry-id' ? '.record-edit' : '[role="checkbox"], button, a[href]',
        scroll: false,
      });
      const targetTop = Math.max(top + 8, Math.min(offset, window.innerHeight - 80));
      window.scrollBy(0, kept.getBoundingClientRect().top - targetTop);
    } else window.scrollBy(0, kept.getBoundingClientRect().top - offset);
  }

  function paint({ todoId: changedTodo, todoTitle, nextTodoId, operation, reaction, focusThreadId, focusStatusId, focusEditAction, removedBranchId } = {}) {
    const t = repo.getThread(id);
    if (!t) { go('/', { replace: true }); return; }

    const previousRow = changedTodo ? body.querySelector(`[data-todo-id="${changedTodo}"]`) : null;
    const laneId = previousRow?.closest('.work-lane')?.dataset.threadId;
    const completing = operation === 'complete';
    const completingTarget = completing && locatedTodo === changedTodo;
    if (completingTarget) {
      locatedTodo = nextTodoId || null;
      replaceRouteQuery({ todo: locatedTodo });
    }
    if (removedBranchId) {
      if (locatedTodo && ![t, ...t.children].some((thread) => repo.todosOfThread(thread.id).some((todo) => todo.id === locatedTodo))) locatedTodo = null;
      replaceRouteQuery({ todo: locatedTodo, ...(queryId(query, 'branch') === removedBranchId ? { branch: null } : {}) });
    }

    // 重绘会重建时间线里的图片，旧地址跟着这一次换掉
    closeChoiceMenu();
    const collect = nextGeneration();

    page.dataset.editing = String(editing);
    ask.hidden = editing;
    editButton.textContent = editing ? '完成编辑' : '编辑事项';
    editButton.setAttribute('aria-expanded', String(editing));
    editor.hidden = !editing;
    editor.replaceChildren(...(editing ? [editInfo(t), editManagement(t)] : []));
    const openCompleted = new Set([...body.querySelectorAll('[data-completed-thread][open]')].map((node) => node.dataset.completedThread));
    const latestOpen = !!content.querySelector('.latest-context[open]');
    head.replaceChildren(header(t));
    composer?.refresh(t);
    viewBar.replaceChildren(tabs);
    content.replaceChildren();
    if (view === 'records') content.appendChild(timelineBlock(t));
    else if (view === 'todos') content.appendChild(todoRecords(t));
    else if (t.children.length) {
      const coordination = repo.todosOfThread(id).length ? coordinationBlock(t) : null;
      const branches = branchBlock(t, operation === 'reopen' ? changedTodo : locatedTodo);
      content.appendChild(branches);
      if (coordination) content.appendChild(coordination);
    } else {
      const overview = el('div', { class: 'leaf-overview' });
      if (t.open_todos + t.done_todos) overview.append(el('section', {
        dataset: { taskOwner: String(id) }, 'aria-label': '待办',
      }, [renderTodos(id, { editing, onChange: paint, agenda })]));
      else if (t.status !== 'done') overview.append(el('button', {
        class: 'text-link first-todo', 'aria-haspopup': 'dialog', onClick: () => addTodoDialog(t, paint),
      }, [glyph('plus'), '添加第一项待办']));
      if (t.last_entry) overview.append(latestBlock(t.last_entry, latestOpen));
      content.append(overview);
    }
    for (const group of body.querySelectorAll('[data-completed-thread]')) group.open = openCompleted.has(group.dataset.completedThread);
    collect();
    if (changedTodo) {
      const row = body.querySelector(`[data-todo-id="${changedTodo}"]`);
      const lane = laneId && body.querySelector(`.work-lane[data-thread-id="${laneId}"]`);
      const summary = completing ? row?.closest('details')?.querySelector('summary') : null;
      const next = completing
        ? body.querySelector(`[data-todo-id="${nextTodoId}"][data-done="false"]`) || lane?.querySelector('[data-todo-id][data-done="false"]')
        : null;
      if (next) focusItem(next, { control: '[role="checkbox"]', scroll: 'nearest' });
      else if (summary) focusItem(summary, { scroll: 'nearest', mark: false, expand: false });
      else if (completing && lane) focusItem(lane.querySelector('.work-lane__link'), { scroll: 'nearest', mark: false });
      else focusItem(row, {
        control: operation === 'edit' ? 'button.todo__text, button.work-todo__text' : '[role="checkbox"]',
        scroll: false, mark: operation === 'edit',
      });
      if (completing && (completingTarget || (lane && !editing))) {
        const mainId = repo.parentOf(id)?.id || id;
        const reminder = completingTarget && repo.attentionItems(Infinity)
          .find((item) => item.thread && (repo.parentOf(item.thread.id)?.id || item.thread.id) === mainId);
        completionToast?.();
        completionToast = toast(`已完成「${todoTitle}」`, reminder ? {
          reaction, action: '下一条提醒', onAction: () => go(attentionPath(reminder), { replace: true }), duration: 8500,
        } : {
          reaction, action: '撤销', duration: 6500, onAction: async () => {
            try {
              await repo.updateTodo(changedTodo, { done: false });
              if (!page.isConnected) { document.dispatchEvent(new Event('shixian:records-saved')); return; }
              if (completingTarget) {
                locatedTodo = changedTodo;
                replaceRouteQuery({ todo: locatedTodo });
              }
              paint({ todoId: changedTodo, operation: 'reopen' });
            } catch (error) { toast(error.message); }
          },
        });
      } else if (completing || operation === 'reopen') showReaction(reaction);
    } else if (focusThreadId) {
      const list = body.querySelector(`[data-task-owner="${focusThreadId}"], .work-lane[data-thread-id="${focusThreadId}"]`);
      (list?.querySelector('[data-done="false"] button.todo__text, [data-done="false"] button.work-todo__text')
        || list?.querySelector('summary') || tabs.querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
    } else if (focusStatusId) {
      (body.querySelector(`[data-edit-status="${focusStatusId}"] [aria-pressed="true"]`)
        || head.querySelector('.work-status--picker') || editButton).focus({ preventScroll: true });
    } else if (focusEditAction) {
      (editor.querySelector(`[data-edit-action="${focusEditAction}"]`) || editButton).focus({ preventScroll: true });
    } else if (removedBranchId) {
      (body.querySelector('.work-lane__link') || editButton).focus({ preventScroll: true });
    }
    requestAnimationFrame(onScroll);
  }

  bindStickyTopbar(page);

  /* ── 头部 ── */

  function afterQuickStatus() {
    if (page.isConnected) paint({ focusStatusId: head.contains(document.activeElement) ? id : null });
  }

  function header(t) {
    const head = el('div', { class: 'thread-head' });

    const parent = repo.parentOf(t.id);
    const draftName = editing ? getInfoDraft(`${t.id}:${t.created_at}`).title : null;
    head.appendChild(el('h1', { class: 'record-title', text: draftName?.trim() || t.title }));
    head.appendChild(el('div', { class: 'thread-head__meta' }, [
      t.children.length ? statusMark(t) : editing ? null : pickWorkStatus(t, afterQuickStatus),
      !editing ? waitingDuration(t) : null,
      parent ? el('span', { class: 'thread-head__time thread-head__scope', text: `主事项 · ${parent.title}` }) : null,
      t.open_todos + t.done_todos > 0 ? taskMeter(t) : null,
    ]));
    if (editing) return head;
    const facts = [];
    if (t.due_date) facts.push(el('span', { class: 'fact', dataset: { tone: dueTone(t.due_date) }, text: dueLabel(t.due_date) }));
    if (t.counterpart) facts.push(el('span', { class: 'fact' }, [el('span', { class: 'fact__label', text: '相关人' }), t.counterpart]));
    if (facts.length) head.appendChild(el('div', { class: 'thread-head__facts' }, facts));

    return head;
  }

  function waitingDuration(t) {
    if (t.children.length || t.status !== 'waiting' || !t.waiting_since) return null;
    const days = daysBetween(ymd(new Date(t.waiting_since)), ymd());
    return el('span', {
      class: `thread-head__time${days >= 3 ? ' is-stale' : ''}`,
      text: days >= 1 ? `已等 ${days} 天` : '今天开始等',
    });
  }

  /* ── 分支 ── */

  /** 一条线分成几路走时，这里就是每一路的入口 */
  function branchBlock(t, revealTodoId) {
    return el('section', { class: 'branch-overview' }, [
      el('div', { class: 'branch-overview__head' }, [
        el('h2', { class: 'section__title', text: '子事线' }),
        el('span', { class: 'section__count', text: `${t.children.length} 路` }),
      ]),
      renderWorkMap(t, { editing, revealTodoId, expanded, onChange: paint }),
    ]);
  }

  /* ── 待办 ── */
  function coordinationBlock(t) {
    const { total, done } = todoProgress(id);
    const hasPending = done < total;
    const hasBranchTodos = t.open_todos + t.done_todos > total;
    const head = hasPending ? el('div', { class: 'section__head' }, [
      el('h2', { class: 'section__title', text: '统筹待办' }),
      hasBranchTodos ? el('span', { class: 'section__count', text: `${done}/${total}` }) : null,
    ]) : null;
    return el('section', { class: 'section', dataset: { taskOwner: String(t.id) }, 'aria-label': '统筹待办' }, [
      head, renderTodos(id, { editing, onChange: paint }),
    ]);
  }

  function todoRecords(t) {
    const children = [...t.children].sort((a, b) => a.id - b.id);
    const owners = [t, ...children].filter((owner) => repo.todosOfThread(owner.id).length);
    return el('section', { class: 'todo-records', 'aria-label': '待办列表' }, owners.length ? owners.map((owner) => el('div', {
      class: 'todo-record-group', dataset: { taskOwner: String(owner.id) },
    }, [
      children.length ? el('h2', { class: 'todo-record-owner', text: owner.id === t.id ? '主事项' : owner.title }) : null,
      renderTodos(owner.id, { editing, onChange: paint, agenda }),
    ])) : [el('p', { class: 'todo-empty', text: '还没有待办。' })]);
  }

  /* ── 时间线 ── */
  function timelineBlock(t) {
    const branchTitles = new Map((t.children || []).map((k) => [k.id, k.title]));
    const container = el('section', { class: 'section history-view' });
    const slot = el('div');
    if (recordFilter !== 'all' && (recordFilter !== String(id) && !branchTitles.has(Number(recordFilter)))) recordFilter = 'all';
    if (t.children.length) {
      const filter = choiceMenu({
        label: '筛选进展记录', value: recordFilter,
        choices: [['all', '全部进展'], [id, '主事项'], ...t.children.map((kid) => [kid.id, kid.title])],
        onSelect: (value) => {
          recordFilter = value;
          replaceRouteQuery({ filter: recordFilter === 'all' ? null : recordFilter, entry: null, attachment: null });
          draw();
        },
      });
      filter.button.classList.add('record-filter');
      viewBar.append(filter.node);
    }
    function draw() {
      const entries = recordFilter === 'all' ? repo.entriesOfThread(id, { includeChildren: true }) : repo.entriesOfThread(Number(recordFilter));
      const collect = nextGeneration();
      slot.replaceChildren(renderTimeline(entries, {
        editing, onChange: afterRecordChange, currentThreadId: id, branchTitles, expandedEntries,
        filteredBranchId: branchTitles.has(Number(recordFilter)) ? Number(recordFilter) : null,
      }));
      collect();
    }
    function afterRecordChange(entryId) {
      if (!page.isConnected) return;
      const index = [...slot.querySelectorAll('.tl-item')].findIndex((node) => Number(node.dataset.entryId) === entryId);
      draw();
      const row = slot.querySelector(`[data-entry-id="${entryId}"]`) || slot.querySelectorAll('.tl-item')[index]
        || slot.querySelector('.tl-item:last-child');
      if (row) focusItem(row, { control: '.record-edit', scroll: 'nearest', mark: false });
      else editButton.focus({ preventScroll: true });
    }
    draw();
    container.appendChild(slot);
    return container;
  }

  function latestBlock(entry, open) {
    const text = repo.entryPreview(entry);
    const line = text.split('\n', 1)[0].trim();
    const label = el('span', { class: 'latest-context__label', text: '最近进展' });
    const body = el('p', { class: 'latest-context__text', text });
    if (text === line && [...line].length <= 24) {
      return el('aside', { class: 'latest-context' }, [label, body]);
    }
    return el('details', { class: 'latest-context', open }, [
      el('summary', {}, [
        label,
        el('span', { class: 'latest-context__preview', text: [...line].slice(0, 24).join('') + '…' }),
        el('span', { class: 'latest-context__time', text: relative(entry.occurred_at) }),
      ]),
      body,
    ]);
  }

  /* ── 交互 ── */
  function editInfo(t) {
    const key = `${t.id}:${t.created_at}`;
    const original = { title: t.title, due_date: t.due_date || '', counterpart: t.counterpart || '' };
    const draft = getInfoDraft(key);
    const input = (field, label, type = 'text') => el('input', {
      class: 'field', id: `edit-${field}`, type, value: draft[field] ?? original[field], 'aria-label': label,
    });
    const name = input('title', '事项名称');
    const due = input('due_date', '截止日', 'date');
    const person = input('counterpart', '相关人');
    const inputs = { title: name, due_date: due, counterpart: person };
    const error = el('p', { class: 'form-error', role: 'alert' });
    const pending = el('p', { class: 'small muted detail-editor__status', role: 'status' });
    const clear = el('button', {
      class: 'btn btn--sm detail-editor__clear', text: '清除日期', type: 'button',
      onClick: () => { due.value = ''; onInput(); due.focus(); },
    });
    const field = (label, control, className, action) => el('div', { class: className }, [
      el('div', { class: 'detail-editor__label' }, [
        el('label', { for: control.id, text: label, class: 'field-label' }), action,
      ]),
      control,
    ]);
    const form = el('div', { class: 'detail-editor__info', role: 'group', 'aria-label': '基本信息' }, [
      el('div', { class: 'detail-editor__fields' }, [
        field('事项名称', name, 'detail-editor__name'),
        field('截止日', due, 'detail-editor__date', clear),
        field('相关人', person, 'detail-editor__person'),
      ]),
      el('div', { class: 'detail-editor__save' }, [pending, error]),
    ]);
    for (const control of Object.values(inputs)) {
      control.addEventListener('input', onInput);
      if (control !== due) control.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); toggleEditing(); }
      });
    }
    function changes(trim = false) {
      const edits = {};
      for (const [field, control] of Object.entries(inputs)) {
        const value = trim ? control.value.trim() : control.value;
        if (value !== original[field]) edits[field] = value;
      }
      return edits;
    }
    function remember() {
      const draft = changes();
      saveInfoDraft(key, draft);
      return draft;
    }
    function onInput() {
      remember();
      error.textContent = '';
      sync();
    }
    function sync() {
      const dirty = !!Object.keys(changes(true)).length;
      form.dataset.dirty = String(dirty);
      pending.hidden = !dirty || savingInfo;
      pending.textContent = dirty ? '基本信息尚未保存，完成编辑时保存' : '';
      const heading = head.querySelector('h1');
      if (heading) heading.textContent = name.value.trim() || original.title;
      onScroll();
      editButton.disabled = savingInfo;
      editButton.textContent = savingInfo ? '保存中…' : '完成编辑';
      editButton.setAttribute('aria-busy', String(savingInfo));
      clear.hidden = !due.value;
      for (const control of [...Object.values(inputs), clear]) control.disabled = savingInfo;
    }
    async function submit() {
      if (savingInfo) return false;
      if (!name.value.trim()) {
        error.textContent = '请填写事项名称。';
        name.focus();
        return false;
      }
      if (!Object.keys(changes(true)).length) return true;
      const submitted = remember();
      const patch = changes(true);
      if ('due_date' in patch && !patch.due_date) patch.due_date = null;
      savingInfo = true;
      sync();
      try {
        await repo.updateThread(t.id, patch);
      } catch (err) {
        savingInfo = false;
        const message = err.message || '保存失败，请重试。';
        if (form.isConnected) { error.textContent = message; sync(); }
        else {
          toast(message);
          if (page.isConnected && editing) paint();
        }
        return false;
      }
      savingInfo = false;
      const remaining = { ...getInfoDraft(key) };
      for (const [field, value] of Object.entries(submitted)) {
        if (remaining[field] === value) delete remaining[field];
      }
      saveInfoDraft(key, remaining);
      if (page.isConnected) {
        paint();
        editButton.focus({ preventScroll: true });
      } else document.dispatchEvent(new Event('shixian:records-saved'));
      toast('已保存事项');
      return true;
    }
    submitInfo = submit;
    sync();
    return form;
  }

  function editManagement(t) {
    const parent = repo.parentOf(t.id);
    const hasKids = t.children.length > 0;
    const management = [
      parent ? null : ['new-branch', '新建子事线', () => createBranch(t.id, () => {
        if (page.isConnected) paint({ focusEditAction: 'new-branch' });
      })],
      hasKids && t.status !== 'done' ? ['finish', '完结整件事', () => completeWholeThread(t)] : null,
      parent
        ? ['detach', '移出主事项', () => detachFromParent(t, parent)]
        : hasKids
          ? null
          : ['attach', '挂到另一件事下面', () => pickParent(t)],
      ['delete', parent ? '删除子事线' : '删除事项', async () => {
        if (await confirmThreadDeletion(id) && page.isConnected) {
          saveInfoDraft(`${t.id}:${t.created_at}`, {});
          go(parent ? `/thread/${parent.id}` : '/', { replace: true });
        }
      }, true],
    ];
    const actions = el('div', { class: 'detail-editor__actions', role: 'group', 'aria-label': '管理事项' }, management.filter(Boolean)
      .map(([action, label, fn, danger]) => el('button', {
        class: `btn btn--sm${danger ? ' btn--danger detail-editor__delete' : ''}`,
        text: label, type: 'button', dataset: { editAction: action }, 'aria-haspopup': 'dialog',
        onClick: async () => {
          try { await fn(); }
          catch (err) { toast(err.message || '修改失败，请重试。'); }
        },
      })));
    return el('div', { class: 'detail-editor__management' }, [
      hasKids ? null : editWorkStatus(t, paint),
      actions,
    ]);
  }

  async function completeWholeThread(t) {
    const ok = await confirmDialog({
      title: '完结整件事？',
      message: `「${t.title}」及其 ${t.children.length} 条子事线将标为已完结，从在办事项收起。`,
      confirmText: '确认完结',
    });
    if (!ok) return;
    try {
      const changes = await repo.completeThread(id);
      toast(`已完结「${t.title}」`, { reaction: 'cheer', action: '撤销', duration: 10000, onAction: async () => {
        try {
          await repo.undoCompleteThread(changes);
          go(`/thread/${id}`);
          toast('已恢复事项和子事线的原状态');
        } catch (error) { toast(error.message); }
      } });
      go('/');
    } catch (error) { toast(error.message); }
  }

  /** 把这条分支还回顶层，它自己的进展和待办都跟着走 */
  async function detachFromParent(t, parent) {
    const ok = await confirmDialog({
      title: `从「${parent.title}」里移出来？`,
      message: '它不会消失，只是回到首页单独占一行，别的都不变。',
      confirmText: '移出来',
    });
    if (!ok) return;
    await repo.setParent(t.id, null);
    toast('已经移出来了，现在是独立的一条事线');
    if (page.isConnected) paint({ focusEditAction: 'new-branch' });
  }

  /** 挑一条线当它的父线；只列顶层，选完就挂过去 */
  function pickParent(t) {
    const candidates = repo.listThreads({ includeDone: false }).filter((x) => x.id !== t.id);

    const s = sheet({
      title: '挂到哪件事下面',
      description: '它会变成那件事的一路分支，首页不再单独占一行。',
      footer: ({ close }) => el('button', { class: 'btn btn--block', text: '取消', onClick: close }),
    });

    if (!candidates.length) {
      s.body.appendChild(el('p', { class: 'small muted', text: '还没有别的事线可以挂。先建一条，再回来。' }));
      return;
    }

    const list = el('div', { style: { paddingBottom: '8px' } });
    for (const c of candidates) {
      list.appendChild(el('button', {
        class: 'pick-row',
        onClick: async () => {
          s.close();
          try {
            await repo.setParent(t.id, c.id);
            toast(`已挂到「${c.title}」下面`);
            if (page.isConnected) paint({ focusEditAction: 'detach' });
          } catch (err) {
            toast(err?.message || '没挂上');
          }
        },
      }, [el('span', { class: 'grow', text: c.title })]));
    }
    s.body.appendChild(list);
  }

  paint();
  return page;
}
