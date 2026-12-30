/** 子事线总览：先看待办，最近的进展一行带过。 */
import { el, icon } from '../dom.js';
import { followLink } from '../router.js';
import { dueLabel, dueTone, truncate, ymd, daysBetween } from '../format.js';
import { editTodo, todoCheckbox, addTodoDialog } from './todo-list.js';
import { confirmThreadDeletion } from './thread-delete.js';
import { editWorkStatus, STATUS_LABEL } from './work-status.js';
import * as repo from '../repo.js';

const PREVIEW_TODOS = 2;

export function statusMark(thread) {
  return el('span', {
    class: 'work-status', dataset: { status: thread.status },
  }, [
    el('span', { class: 'work-status__dot', 'aria-hidden': 'true' }),
    el('span', { text: STATUS_LABEL[thread.status] }),
  ]);
}

/** 仅表达勾选的待办比例，不把它当作整件事的完成百分比。 */
export function taskMeter(thread) {
  const done = thread.done_todos || 0;
  const total = done + (thread.open_todos || 0);
  const meter = el('div', { class: 'task-meter', dataset: { total: String(total), done: String(done) } }, [
    // 「完成」两个字在手机上省掉，读作「待办 1 / 11」，一行就能放下。
    el('span', { class: 'task-meter__label' }, total
      ? ['待办', el('span', { class: 'task-meter__word', text: '完成' }), ` ${done} / ${total}`]
      : ['还没列待办']),
  ]);
  meter.style.setProperty('--done-ratio', total ? String(done / total) : '0');
  if (total) meter.appendChild(el('div', {
    class: 'task-meter__track', role: 'progressbar',
    'aria-label': `${thread.title}的待办完成情况`,
    'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done),
    'aria-valuetext': `${total} 项待办，已完成 ${done} 项`,
  }, [el('span', { style: { width: `${done / total * 100}%` } })]));
  return meter;
}

export function renderWorkMap(thread, { editing = false, revealTodoId = null, expanded = new Set(), onChange } = {}) {
  // 固定位置比按最新消息重新排序更适合一眼找工作。
  const kids = [...(thread.children || [])].sort((a, b) => a.id - b.id);
  return el('div', {
    class: 'work-map',
    'aria-label': `${thread.title}的子事线`,
  }, kids.map((kid) => workLane(kid, { editing, revealTodoId, expanded, onChange })));
}

function workLane(thread, { editing, revealTodoId, expanded, onChange }) {
  const todos = repo.todosOfThread(thread.id);
  const pending = todos.filter((todo) => !todo.done);
  const completed = todos.filter((todo) => todo.done);
  const target = todos.find((todo) => todo.id === revealTodoId);
  const showCompleted = completed.length > 0 && (!pending.length || editing || target?.done);
  const preview = thread.status === 'done' ? [] : pending.slice(0, PREVIEW_TODOS);
  const canExpand = !editing && preview.length > 0 && pending.length > preview.length;
  if (canExpand && target && !target.done && !preview.includes(target)) expanded.add(thread.id);
  const expandedHere = () => canExpand && expanded.has(thread.id);
  const shown = editing || expandedHere() || (target && !target.done && !preview.includes(target)) ? pending : preview;
  const lane = el('section', {
    class: 'work-lane', dataset: { threadId: String(thread.id), status: thread.status },
    'aria-label': thread.title,
  });
  const path = `/thread/${thread.id}`;
  const heading = el('div', { class: 'work-lane__head' }, [
    el('h3', { class: 'work-lane__title' }, [el('a', {
      class: 'work-lane__link', href: `#${path}`, dataset: { navKey: `branch:${thread.id}` },
      onClick: (event) => followLink(event, path),
    }, [thread.title, el('span', { class: 'work-lane__arrow', text: '›', 'aria-hidden': 'true' })])]),
    editing ? null : laneMeta(thread),
  ]);
  lane.appendChild(heading);
  const content = el('div', { class: 'work-lane__content' });
  if (editing) {
    content.appendChild(el('div', { class: 'work-lane__actions' }, [
      editWorkStatus(thread, onChange),
      el('button', {
        class: 'btn btn--sm btn--danger', text: '删除子事线',
        'aria-label': `删除子事线：${thread.title}`, 'aria-haspopup': 'dialog',
        onClick: async (event) => {
          const control = event.currentTarget;
          if (await confirmThreadDeletion(thread.id) && control.isConnected) onChange?.({ removedBranchId: thread.id });
        },
      }),
    ]));
  }

  const taskList = el('div', { class: 'work-tasks' });
  for (const todo of shown) taskList.appendChild(workTodo(todo, { editing, onChange }));
  if (canExpand) {
    const toggle = el('button', {
      class: 'work-lane__note', onClick: () => {
        if (expandedHere()) {
          expanded.delete(thread.id);
          for (const node of [...taskList.querySelectorAll('.work-todo')].slice(preview.length)) node.remove();
        } else {
          expanded.add(thread.id);
          for (const todo of pending.slice(preview.length)) toggle.before(workTodo(todo, { onChange }));
        }
        sync();
      },
    });
    function sync() {
      toggle.textContent = expandedHere() ? '收起待办' : `另有 ${pending.length - preview.length} 项待办`;
      toggle.setAttribute('aria-expanded', String(expandedHere()));
    }
    sync();
    taskList.appendChild(toggle);
  } else if (!todos.length && !editing && !thread.last_entry && thread.status === 'active') {
    taskList.appendChild(el('p', { class: 'work-lane__note', text: '暂无待办' }));
  }
  // 编辑时每一路都能直接加待办；按钮紧跟在未完成的待办后面（「已完成」之前），就是新待办会出现的位置。
  if (editing) taskList.appendChild(el('button', {
    class: 'btn btn--sm work-lane__add', type: 'button', 'aria-haspopup': 'dialog',
    'aria-label': `给「${thread.title}」加待办`, onClick: () => addTodoDialog(thread, onChange),
  }, [el('span', { class: 'work-lane__add-icon', html: icon.plus, 'aria-hidden': 'true' }), '加待办']));
  if (showCompleted) taskList.appendChild(el('details', {
    class: 'work-completed', dataset: { completedThread: String(thread.id) },
  }, [
    el('summary', { text: `已完成 ${completed.length} 项` }),
    ...completed.map((todo) => workTodo(todo, { editing, onChange })),
  ]));
  if (taskList.childElementCount) content.appendChild(taskList);
  if (!editing && thread.last_entry) content.appendChild(latestLine(thread.last_entry));
  lane.appendChild(content);
  return lane;
}

function laneMeta(thread) {
  const waiting = thread.status === 'waiting';
  const days = waiting ? daysBetween(ymd(new Date(thread.waiting_since)), ymd()) : 0;
  const urgency = thread.status !== 'done' && dueTone(thread.due_date);
  if (thread.status === 'active' && !urgency) return null;
  return el('div', { class: 'work-lane__meta' }, [
    thread.status === 'active' ? null : el('span', {
      class: 'work-lane__status',
      text: waiting && days > 0 ? `等回复 · 已等 ${days} 天` : STATUS_LABEL[thread.status],
    }),
    urgency ? el('span', { class: 'work-due', dataset: { tone: urgency }, text: dueLabel(thread.due_date) }) : null,
  ]);
}

function latestLine(entry) {
  return el('p', { class: 'work-latest' }, [
    el('span', { class: 'work-latest__label', text: '最近进展' }),
    el('span', { class: 'work-latest__text', text: truncate(repo.entryPreview(entry), 84) }),
  ]);
}

function workTodo(todo, { editing = false, onChange } = {}) {
  return el('div', { class: 'work-todo', dataset: { done: String(todo.done), todoId: String(todo.id) } }, [
    todoCheckbox(todo, onChange),
    el(editing ? 'button' : 'span', { class: 'work-todo__text', title: editing ? '修改待办' : null, onClick: editing ? () => editTodo(todo, onChange) : null }, [
      el('span', { text: todo.title }),
      todo.due_date && !todo.done ? el('span', { class: 'work-due', dataset: { tone: dueTone(todo.due_date) }, text: dueLabel(todo.due_date) }) : null,
    ]),
  ]);
}
