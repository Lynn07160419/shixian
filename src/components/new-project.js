import { el, glyph, isComposing } from '../dom.js';
import { sheet, toast } from '../ui.js';
import { bulkNewThreads, parseTitles } from './bulk-new.js';
import { quickDates } from './date-tools.js';
import { createThread } from '../repo.js';

/** 建一件事时可以同时列出待办。两类记录在一个事务中提交。 */
export function newProject(onCreate) {
  const name = el('input', { class: 'field', 'aria-label': '事项名称', placeholder: '这件事叫什么' });
  const due = el('input', { class: 'field', type: 'date', 'aria-label': '事项截止日' });
  const tasks = el('textarea', { class: 'field', 'aria-label': '初始待办', placeholder: '每行一项，可以直接粘贴清单', rows: 3 });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary grow', text: '建立', onClick: submit });
  let saving = false;
  const dialog = sheet({
    title: '新建事项', canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: close }), save]),
  });
  const bulk = el('button', { class: 'text-link', onClick: () => {
    dialog.close();
    bulkNewThreads({ onDone: () => onCreate(), initial: name.value });
  } }, [glyph('list'), '一次建多件']);
  const count = el('span', { class: 'small muted', role: 'status' });
  const sync = () => {
    const n = parseTitles(tasks.value).length;
    count.textContent = n ? `将添加 ${n} 项待办` : '';
    bulk.hidden = !!(tasks.value.trim() || due.value);
  };
  dialog.body.append(name, bulk, el('label', { class: 'input-block' }, ['事项截止日（可选）', due]),
    quickDates(due), el('label', { class: 'input-block' }, ['接下来要做的事（可选）', tasks]), count, error);
  dialog.body.addEventListener('input', sync);
  name.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); submit(); }
  });
  async function submit() {
    if (saving) return;
    saving = true;
    const controls = dialog.panel.querySelectorAll('button, textarea, input');
    controls.forEach(node => { node.disabled = true; });
    try {
      const thread = await createThread({ title: name.value, due_date: due.value, todos: parseTitles(tasks.value) });
      dialog.close(); onCreate(thread);
      toast(`已建「${thread.title}」`, { reaction: 'wave' });
    } catch (err) { error.textContent = err.message; }
    finally { saving = false; controls.forEach(node => { node.disabled = false; }); }
  }
}
