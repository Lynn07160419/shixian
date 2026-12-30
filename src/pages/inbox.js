/** 收件箱：先记下来还没归类的东西。 */

import { el, icon } from '../dom.js';
import { confirmDialog, toast, emptyState, nextGeneration } from '../ui.js';
import { relative, truncate } from '../format.js';
import * as repo from '../repo.js';
import { renderAttachments } from '../components/timeline.js';
import { deleteRecordButton, editRecord } from '../components/entry-actions.js';
import { pickThreads } from '../components/thread-picker.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';

export async function render() {
  const page = el('div');
  const body = el('div');
  const selecting = new Set();
  const checkboxes = new Map();
  let selectMode = false;

  const selectAllBtn = el('button', {
    class: 'btn btn--primary btn--sm',
    onClick: () => {
      const allSelected = selecting.size === checkboxes.size;
      selecting.clear();
      if (!allSelected) for (const id of checkboxes.keys()) selecting.add(id);
      syncSelection();
    },
  });
  const selectBtn = el('button', {
    class: 'btn btn--ghost btn--sm',
    onClick: () => {
      selectMode = !selectMode;
      selecting.clear();
      paint();
      if (selectMode) selectAllBtn.focus({ preventScroll: true });
    },
  });

  const count = el('span', { class: 'small faint grow', role: 'status' });
  const deleteBtn = el('button', {
    class: 'btn btn--danger', text: '删除所选', 'aria-haspopup': 'dialog', onClick: deleteSelected,
  });
  const classifyBtn = el('button', {
    class: 'btn btn--primary', text: '归类所选', 'aria-haspopup': 'dialog', onClick: classifySelected,
  });
  const batchBar = el('div', { class: 'batch-actions' }, [count, deleteBtn, classifyBtn]);

  page.appendChild(topbar({
    back: true,
    title: '收件箱',
    actions: [selectAllBtn, selectBtn],
  }));
  page.append(body, batchBar);
  bindStickyTopbar(page);

  function paint() {
    const entries = repo.inboxEntries();
    const collect = nextGeneration();
    body.replaceChildren();
    checkboxes.clear();

    selectBtn.hidden = !entries.length;
    selectBtn.textContent = selectMode ? '退出选择' : '批量处理';
    batchBar.hidden = selectAllBtn.hidden = !selectMode || !entries.length;

    if (!entries.length) {
      body.appendChild(emptyState({
        title: '收件箱空了',
        hint: '在首页写下进展，可以先存进收件箱。',
      }));
      collect();
      return;
    }

    if (!selectMode) body.appendChild(el('p', {
      class: 'small faint',
      style: { padding: '12px 0 14px' },
      text: `${entries.length} 条待归类`,
    }));

    const list = el('div', { class: selectMode ? 'threads inbox-list--selecting' : 'threads' });
    for (const e of entries) list.appendChild(row(e));
    body.appendChild(list);

    if (selectMode) syncSelection();
    collect();
  }

  function syncSelection() {
    for (const [id, check] of checkboxes) check.setAttribute('aria-checked', String(selecting.has(id)));
    selectAllBtn.textContent = selecting.size === checkboxes.size ? '取消全选' : '全选';
    count.textContent = `已选 ${selecting.size} 条`;
    deleteBtn.disabled = classifyBtn.disabled = !selecting.size;
  }

  function toggle(entry) {
    if (selecting.has(entry.id)) selecting.delete(entry.id);
    else selecting.add(entry.id);
    syncSelection();
  }

  function row(entry) {
    const preview = truncate(repo.entryPreview(entry), 48);
    const content = truncate(entry.content, 320) || (entry.attachments.length ? '' : '这条记录的附件已移除');

    const check = selectMode ? el('button', {
      class: 'todo__box',
      html: icon.check,
      role: 'checkbox',
      'aria-label': `选中「${preview}」`,
      onClick: () => toggle(entry),
    }) : null;
    if (check) checkboxes.set(entry.id, check);

    const acts = selectMode ? null : el('div', { class: 'inbox-row__acts' }, [
      el('button', {
        class: 'btn btn--sm inbox-classify',
        text: '归类', 'aria-label': `归类「${preview}」`, 'aria-haspopup': 'dialog',
        onClick: () => classify(entry),
      }),
      el('button', {
        class: 'btn btn--sm record-edit', text: '编辑',
        'aria-label': `编辑记录：${preview}`, 'aria-haspopup': 'dialog',
        onClick: () => editRecord(entry, { canDelete: false, onChange: afterRecordChange }),
      }),
      deleteRecordButton(entry, { onChange: afterRecordChange }),
    ]);

    return el('div', {
      class: 'thread thread--inbox', dataset: { entryId: String(entry.id) },
    }, [
      el('div', { class: 'row', style: { alignItems: 'flex-start', gap: '10px' } }, [
        check,
        el('div', { class: 'grow' }, [
          content ? el('div', { class: 'inbox-text', text: content }) : null,
          entry.attachments.length ? renderAttachments(entry.attachments) : null,
          el('div', { class: 'thread__sub' }, [
            el('span', { class: 'thread__meta', text: relative(entry.occurred_at) }),
            acts,
          ]),
        ]),
      ]),
    ]);
  }

  function afterRecordChange(id) {
    if (!page.isConnected) return;
    const index = [...body.querySelectorAll('.thread--inbox')].findIndex((row) => Number(row.dataset.entryId) === id);
    paint();
    const row = body.querySelector(`[data-entry-id="${id}"]`);
    const next = body.querySelectorAll('.thread--inbox')[index] || body.querySelector('.thread--inbox:last-child');
    (row?.querySelector('.record-edit') || next?.querySelector('.inbox-classify') || page.querySelector('.topbar__back')).focus({ preventScroll: true });
  }

  function finishBatch(message, reaction) {
    if (!page.isConnected) return;
    selecting.clear();
    selectMode = false;
    paint();
    (selectBtn.hidden ? page.querySelector('.topbar__back') : selectBtn).focus({ preventScroll: true });
    toast(message, { reaction });
  }

  async function classifySelected() {
    const entryIds = [...selecting];
    const ids = await pickThreads({ selected: [], title: `把这 ${entryIds.length} 条记录归到哪里`, classify: true });
    if (!ids?.length) return;
    await repo.attachEntries(entryIds, ids);
    const names = ids.map((id) => repo.getThread(id)?.title).filter(Boolean);
    finishBatch(`已把 ${entryIds.length} 条记录归到${formatTargets(names)}`, 'hit');
  }

  async function deleteSelected() {
    const entryIds = [...selecting];
    const result = await confirmDialog({
      title: `删除所选的 ${entryIds.length} 条记录？`,
      message: '这些记录的正文和附件会一起删除。',
      confirmText: '删除', danger: true,
      onConfirm: () => repo.deleteInboxEntries(entryIds),
    });
    if (!result) return;
    const { deleted } = result;
    finishBatch(deleted === entryIds.length ? `已删除 ${deleted} 条记录`
      : deleted ? `已删除 ${deleted} 条记录，其余已不在收件箱` : '所选记录已不在收件箱');
  }

  async function classify(entry) {
    const ids = await pickThreads({ selected: [], title: '把这条记录归到哪里', classify: true });
    if (!ids || !ids.length) return;
    await repo.attachEntry(entry.id, ids);
    const names = ids.map((i) => repo.getThread(i)?.title).filter(Boolean);
    toast(`已归到${formatTargets(names)}`, { reaction: 'hit' });
    paint();
  }

  paint();
  return page;
}

function formatTargets(names) {
  if (!names.length) return '选中的事线';
  if (names.length > 2) return `「${names[0]}」等 ${names.length} 条事线`;
  return names.map((name) => `「${name}」`).join('、');
}
