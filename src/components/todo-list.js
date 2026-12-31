/** 待办列表与共用的新增、修改表单。 */
import { autogrow, el, glyph, icon, isComposing } from '../dom.js';
import { toast, sheet, confirmDialog } from '../ui.js';
import { dueLabel, dueTone } from '../format.js';
import * as repo from '../repo.js';
import { pickThreads } from './thread-picker.js';
import { quickDates } from './date-tools.js';
import { go, todoPath } from '../router.js';
import { agendaDays, agendaText } from './todo-agenda.js';

export function todoCheckbox(todo, onChange, orderedOpen) {
  return el('button', {
    class: 'todo__box', role: 'checkbox', 'aria-checked': String(todo.done),
    'aria-label': todo.title, html: icon.check,
    onClick: async (event) => {
      const control = event.currentTarget;
      control.disabled = true;
      control.setAttribute('aria-busy', 'true');
      const pending = todo.done ? [] : (orderedOpen ?? repo.todosOfThread(todo.thread_id).filter((item) => !item.done));
      const index = pending.findIndex((item) => item.id === todo.id);
      const next = index >= 0 ? pending[index + 1] || pending[index - 1] : null;
      try {
        await repo.updateTodo(todo.id, { done: !todo.done });
        control.removeAttribute('aria-busy');
        // 保存成功才显示完成：先让人看清勾掉的是哪一条，再收进「已完成」。
        if (!todo.done) await playCompletion(control);
        onChange?.({
          todoId: todo.id, todoTitle: todo.title, nextTodoId: next?.id, operation: todo.done ? 'reopen' : 'complete',
          reaction: todo.done ? null : next ? 'cheer' : 'sing',
        });
      } catch (error) { control.removeAttribute('aria-busy'); toast(error.message); control.disabled = false; }
    },
  });
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export function playCompletion(control) {
  const row = control.closest('.todo, .work-todo, .project');
  control.setAttribute('aria-checked', 'true');
  row?.classList.add('is-completing');
  // 减少动态效果时不播动画，但仍停留片刻，让完成状态被看见。
  return new Promise((resolve) => setTimeout(resolve, reduceMotion() ? 240 : 420));
}

export function renderTodos(threadId, { editing = false, onChange, agenda } = {}) {
  const todos = repo.todosOfThread(threadId);
  const open = todos.filter((todo) => !todo.done);
  const done = todos.filter((todo) => todo.done);
  const days = agenda && agendaDays(open);
  const orderedOpen = days?.flatMap(day => day.items.map(item => item.todo));
  function row(todo, item) {
    const title = editing ? el('button', {
      class: 'todo__text', text: todo.title, title: '修改待办', onClick: () => editTodo(todo, onChange),
    }) : item ? agendaText(item, agenda.expanded) : el('span', { class: 'todo__text', text: todo.title });
    const due = !agenda && todo.due_date && !todo.done ? el('span', {
      class: 'todo__due', dataset: { tone: dueTone(todo.due_date) },
      text: dueLabel(todo.due_date),
    }) : null;
    return el('div', {
      class: 'todo', dataset: { done: String(todo.done), todoId: String(todo.id) },
    }, [todoCheckbox(todo, onChange, orderedOpen), title, due]);
  }
  const pending = days ? days.map(day => el('section', { class: 'agenda-day' }, [
    day.date || days.length > 1 ? el('h2', {
      class: 'agenda-day__label', text: day.label, dataset: { tone: day.tone },
    }) : null,
    ...day.items.map(item => row(item.todo, item)),
  ])) : open.map(todo => row(todo));
  return el('div', { class: 'todos' }, [
    ...pending,
    done.length ? el('details', { class: 'work-completed', dataset: { completedThread: String(threadId) } }, [
      el('summary', { text: '已完成' }),
      ...done.map(todo => row(todo, agenda && { todo, text: todo.title })),
    ]) : null,
  ]);
}

export function ownerLabel(threadId) {
  const owner = repo.getThread(threadId);
  const parent = owner && repo.parentOf(threadId);
  return owner ? [parent?.title, owner.title].filter(Boolean).join(' / ') : '随手待办';
}

export function editTodo(todo, onChange) {
  const thread = repo.getThread(todo.thread_id);
  return todoForm({
    title: thread ? `修改「${thread.title}」的待办` : '修改待办', content: todo.title, dueDate: todo.due_date,
    ownerId: todo.thread_id,
    onSave: async (content, date, owner) => {
      const patch = {};
      if (owner !== todo.thread_id) patch.thread_id = owner;
      if (date !== todo.due_date) patch.due_date = date;
      if (content !== todo.title) patch.title = content;
      if (Object.keys(patch).length) await repo.updateTodo(todo.id, patch, { previous: todo });
      return { todoId: todo.id, operation: 'edit', moved: owner !== todo.thread_id };
    },
    onRemove: async () => {
      const ok = await confirmDialog({
        title: '删除待办？', message: `将删除「${todo.title}」。`, confirmText: '删除', danger: true,
        onConfirm: () => repo.deleteTodo(todo.id),
      });
      if (!ok) return null;
      return { focusThreadId: todo.thread_id };
    },
    onChange,
  });
}

/** 给某一路直接加一条待办：和修改待办用同一张表，可以当场定日期。 */
export function addTodoDialog(thread, onChange) {
  return todoForm({
    title: `给「${thread.title}」加待办`, content: '', dueDate: null, savedText: '已加上待办',
    onSave: async (content, date) => {
      const todo = await repo.addTodo(thread.id, content.trim(), date);
      return { todoId: todo.id, operation: 'edit', reaction: 'ok' };
    },
    onChange,
  });
}

export function newTodoDialog(onChange, dueDate = null, { content = '', ownerId = null } = {}) {
  return todoForm({
    title: '添加待办', content, ownerId, dueDate, savedText: '已添加待办',
    onSave: async (content, date, owner) => {
      const todo = await repo.addTodo(owner, content.trim(), date);
      return { todoId: todo.id, operation: 'create', reaction: 'ok' };
    },
    onChange,
  });
}

function todoForm({ title, content, dueDate, ownerId, onSave, onRemove, onChange, savedText = '已保存待办' }) {
  const text = el('textarea', {
    class: 'field todo-title-field', value: content, rows: 1, enterKeyHint: 'done',
    placeholder: '下一步具体要做什么', 'aria-label': '待办内容',
  });
  const date = el('input', { class: 'field', type: 'date', value: dueDate || '', 'aria-label': '待办日期' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  let saving = false;
  const save = el('button', { class: 'btn btn--primary grow', text: '保存', onClick: submit });
  const clearDate = el('button', { class: 'btn btn--ghost', text: '清除日期', onClick: () => { date.value = ''; date.dispatchEvent(new Event('input')); } });
  const remove = onRemove ? el('button', { class: 'btn btn--ghost todo-remove', text: '删除待办', onClick: () => commit(onRemove, '已删除待办') }) : null;
  const dialog = sheet({
    title, canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: close }), save]),
  });
  dialog.body.append(text);
  requestAnimationFrame(autogrow(text));
  if (ownerId !== undefined) {
    const label = el('span', { text: ownerLabel(ownerId) });
    const choose = el('button', {
      class: 'todo-owner', type: 'button', 'aria-haspopup': 'dialog',
      onClick: async () => {
        const ids = await pickThreads({ single: true, selected: ownerId ? [ownerId] : [], title: '选择待办归属' });
        if (!ids) return;
        ownerId = ids[0] || null;
        label.textContent = ownerLabel(ownerId);
      },
    }, [glyph('folder'), '归属', label]);
    dialog.body.append(choose);
  }
  dialog.body.append(el('label', { class: 'input-block' }, ['截止日（可选）', date]), quickDates(date),
    el('div', { class: 'row' }, [clearDate, remove]), error);
  function sync() {
    clearDate.hidden = !date.value;
    save.disabled = saving || !text.value.trim();
    if (remove) remove.disabled = saving;
  }
  async function commit(run, message) {
    if (saving) return;
    saving = true;
    const controls = dialog.panel.querySelectorAll('button, input, textarea');
    controls.forEach(node => { node.disabled = true; });
    try {
      const result = await run();
      if (!result) return;
      dialog.close();
      onChange?.(result);
      if (result.moved) {
        const todo = repo.getTodo(result.todoId);
        toast(`已移到「${ownerLabel(todo.thread_id)}」`, {
          action: '查看待办', onAction: () => go(todoPath(todo)), duration: 5500,
        });
      } else toast(message, { reaction: result.reaction });
    } catch (err) { error.textContent = err.message; }
    finally { saving = false; controls.forEach(node => { node.disabled = false; }); sync(); }
  }
  function submit() {
    if (!text.value.trim()) return;
    commit(() => onSave(text.value, date.value || null, ownerId), savedText);
  }
  text.addEventListener('input', sync);
  date.addEventListener('input', sync);
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); submit(); }
  });
  sync();
  return dialog;
}
export function todoProgress(threadId) {
  const todos = repo.todosOfThread(threadId);
  return { total: todos.length, done: todos.filter((todo) => todo.done).length };
}
