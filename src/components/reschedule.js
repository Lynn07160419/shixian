/** 只给眼前这批未完成的待办改截止日，不移动任何日程。 */
import { el } from '../dom.js';
import { sheet, toast } from '../ui.js';
import { dueLabel } from '../format.js';
import { ownerLabel } from './todo-list.js';
import { quickDates } from './date-tools.js';
import { changeDueDates } from '../repo.js';

export function rescheduleTasks(todos, refresh) {
  let saving = false;
  const save = el('button', { class: 'btn btn--primary grow', text: '改期', onClick: submit });
  const dialog = sheet({
    title: '批量改期', description: '只改待办的截止日，已排好的时间保持不变。',
    canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn', text: '取消', onClick: close }), save]),
  });
  const date = el('input', { class: 'field', type: 'date', 'aria-label': '新的截止日', onInput: sync });
  const all = el('button', { class: 'text-link', onClick: () => {
    const check = checks.some(box => !box.checked);
    checks.forEach(box => { box.checked = check; });
    sync();
  } });
  const checks = todos.map(() => el('input', { type: 'checkbox', onChange: sync }));
  const rows = todos.map((todo, i) => el('label', { class: 'due-pick' }, [
    checks[i], el('span', {}, [todo.title, el('small', { text: ownerLabel(todo.thread_id) })]),
    el('small', { text: dueLabel(todo.due_date) || '无日期' }),
  ]));
  const message = el('p', { class: 'form-error', role: 'alert' });
  dialog.body.append(el('label', { class: 'input-block' }, ['新的截止日', date]), quickDates(date), message, all, ...rows);
  const selected = () => todos.filter((_, i) => checks[i].checked);
  function sync() {
    const count = selected().length;
    all.textContent = count === todos.length ? '取消全选' : `全选这 ${todos.length} 项`;
    save.textContent = saving ? '保存中…' : count ? `给 ${count} 项改期` : '选择要改期的待办';
    save.disabled = saving || !count || !date.value;
  }
  async function submit() {
    if (saving || save.disabled) return;
    const targets = selected();
    const controls = dialog.panel.querySelectorAll('input,button');
    saving = true;
    controls.forEach(node => { node.disabled = true; });
    sync();
    try {
      const undo = await changeDueDates(targets.map(todo => ({ id: todo.id, title: todo.title, from: todo.due_date, to: date.value })));
      dialog.close();
      refresh();
      toast(`已将 ${targets.length} 项截止日改为 ${date.value}`, {
        action: '撤销', duration: 8500, onAction: async () => {
          try { await changeDueDates(undo); refresh(); toast('已恢复原截止日'); }
          catch (err) { toast(err.message); }
        },
      });
    } catch (err) {
      message.textContent = err.message;
      message.scrollIntoView({ block: 'nearest' });
      controls.forEach(node => { node.disabled = false; });
      saving = false;
      sync();
    }
  }
  sync();
}
