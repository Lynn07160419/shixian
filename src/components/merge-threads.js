/** 把多件独立事项移到同一个新主事项下。 */
import { el, isComposing } from '../dom.js';
import { sheet, toast } from '../ui.js';
import * as repo from '../repo.js';

export function mergeThreadsDialog(threads, onDone) {
  let saving = false;
  const title = el('input', { class: 'field', required: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary grow', text: '确认合并', disabled: true, onClick: submit });
  const dialog = sheet({
    title: `合并 ${threads.length} 件事项`, description: '所选事项会成为新主事项的子事线。',
    canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: close }), save]),
  });
  dialog.body.append(
    el('label', {}, [el('span', { class: 'field-label', text: '新主事项名称' }), title]),
    error,
    el('ul', { class: 'merge-preview small muted', 'aria-label': '将成为子事线的事项' }, threads.map((thread) =>
      el('li', { text: thread.title }))),
  );
  title.addEventListener('input', sync);
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposing(event)) { event.preventDefault(); submit(); }
  });

  function sync() {
    error.textContent = '';
    save.disabled = saving || !title.value.trim();
  }

  async function submit() {
    if (save.disabled) return;
    saving = true;
    const controls = dialog.panel.querySelectorAll('input, button');
    for (const control of controls) control.disabled = true;
    error.textContent = '';
    try {
      const thread = await repo.mergeThreads({ title: title.value, threadIds: threads.map((item) => item.id) });
      dialog.close();
      onDone?.(thread);
      toast(`已把 ${threads.length} 件事项合并到「${thread.title}」`);
    } catch (err) {
      saving = false;
      for (const control of controls) control.disabled = false;
      sync();
      error.textContent = err.message || '合并失败，请重试。';
    }
  }
}
