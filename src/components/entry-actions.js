import { el, isComposing } from '../dom.js';
import { confirmDialog, sheet, toast } from '../ui.js';
import { toLocalInput, truncate } from '../format.js';
import { newTodoDialog } from './todo-list.js';
import * as repo from '../repo.js';

export function editRecord(entry, { removableFrom = [], onChange, canDelete = true } = {}) {
  const removed = new Set();
  let saving = false;
  const text = el('textarea', { class: 'field', rows: 4, value: entry.content, 'aria-label': '正文', placeholder: '写下这条进展…' });
  const time = el('input', { class: 'field', type: 'datetime-local', value: toLocalInput(entry.occurred_at), 'aria-label': '发生时间' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const files = el('ul', { class: 'record-edit__files' });
  const save = el('button', { class: 'btn btn--primary grow', text: '保存', disabled: true, onClick: submit });
  const dialog = sheet({
    title: '编辑记录',
    canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [
      el('button', { class: 'btn grow', text: '取消', onClick: close }), save,
    ]),
  });
  const belongs = removableFrom.length ? el('div', { class: 'record-edit__links' }, removableFrom.map((thread) => el('button', {
    class: 'text-link', text: `从「${thread.title}」移出`, 'aria-haspopup': 'dialog',
    onClick: async () => {
      const movesToInbox = entry.thread_ids.length === 1;
      const result = await confirmDialog({
        title: `从「${thread.title}」移出这条记录？`,
        message: movesToInbox ? '记录和附件会回到收件箱。' : '记录和附件会留在其他所属事项。',
        confirmText: '移出',
        onConfirm: () => repo.detachEntry(entry.id, thread.id),
      });
      if (!result) return;
      dialog.close();
      toast(result.inbox ? '记录已移到收件箱' : '已移出这项归属');
      onChange?.(entry.id);
    },
  }))) : null;
  dialog.body.append(
    el('label', { class: 'record-edit__field' }, [el('span', { class: 'field-label', text: '正文' }), text]),
    el('label', { class: 'record-edit__field' }, [el('span', { class: 'field-label', text: '发生时间' }), time]),
  );
  if (entry.attachments.length) dialog.body.appendChild(el('div', { class: 'record-edit__field' }, [
    el('span', { class: 'field-label', text: '附件' }), files,
  ]));
  const followUp = el('button', {
    class: 'text-link', text: '根据这条记录加待办', 'aria-haspopup': 'dialog', onClick: () => {
      const owners = entry.thread_ids.filter(id => repo.getThread(id)?.status !== 'done');
      newTodoDialog(() => { dialog.close(); onChange?.(entry.id); }, null, {
        content: entry.content.trim().split(/\r?\n/)[0], ownerId: owners.length === 1 ? owners[0] : null,
      });
    },
  });
  const actions = el('div', { class: 'record-edit__actions' }, [
    followUp, belongs,
    canDelete ? deleteRecordButton(entry, { onChange: () => { dialog.close(); onChange?.(entry.id); } }) : null,
  ]);
  dialog.body.appendChild(actions);
  dialog.body.appendChild(error);
  for (const file of entry.attachments) {
    const button = el('button', {
      class: 'btn btn--sm', text: '移除', 'aria-label': `移除附件：${file.file_name}`,
      onClick: () => {
        if (removed.has(file.id)) removed.delete(file.id); else removed.add(file.id);
        const pending = removed.has(file.id);
        button.textContent = pending ? '撤销移除' : '移除';
        button.setAttribute('aria-label', `${button.textContent}附件：${file.file_name}`);
        row.dataset.removed = String(pending);
        error.textContent = ''; sync();
      },
    });
    const row = el('li', {}, [el('span', { text: file.file_name }), button]);
    files.appendChild(row);
  }
  for (const input of [text, time]) input.addEventListener('input', () => { error.textContent = ''; sync(); });
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isComposing(event)) { event.preventDefault(); submit(); }
  });
  function sync() {
    const dirty = text.value.trim() !== entry.content || time.value !== toLocalInput(entry.occurred_at) || removed.size > 0;
    save.disabled = saving || !dirty;
    if (actions) for (const button of actions.querySelectorAll('button')) button.disabled = saving || dirty;
  }
  async function submit() {
    if (saving || save.disabled) return;
    if (!text.value.trim() && entry.attachments.length === removed.size) {
      error.textContent = '请留一点正文或一个附件。';
      text.focus();
      return;
    }
    const date = new Date(time.value);
    if (Number.isNaN(date.getTime())) {
      error.textContent = '请选择有效的发生时间。';
      time.focus();
      return;
    }
    saving = true;
    const controls = dialog.panel.querySelectorAll('input, textarea, button');
    for (const control of controls) control.disabled = true;
    try {
      await repo.updateEntry(entry.id, {
        content: text.value,
        occurred_at: time.value === toLocalInput(entry.occurred_at) ? entry.occurred_at : date.toISOString(),
        removeAttachmentIds: [...removed],
      });
      dialog.close();
      onChange?.(entry.id);
      toast('已保存记录');
    } catch (err) {
      error.textContent = err.message || '保存失败，请重试。';
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
      sync();
    }
  }
  return dialog;
}

export function deleteRecordButton(entry, { onChange } = {}) {
  return el('button', {
    class: 'btn btn--sm record-delete', text: '删除记录',
    'aria-label': `删除记录：${truncate(repo.entryPreview(entry), 48)}`, 'aria-haspopup': 'dialog',
    onClick: async () => {
      const ok = await confirmDialog({
        title: `删除「${truncate(repo.entryPreview(entry), 32)}」？`,
        message: entry.thread_ids.length
          ? '正文和附件会一起删除，所有所属事项都不再显示这条记录。'
          : '这条记录的正文和附件会一起删除。',
        confirmText: '删除', danger: true, onConfirm: () => repo.deleteEntry(entry.id),
      });
      if (!ok) return;
      onChange?.(entry.id);
      toast('已删除记录');
    },
  });
}
