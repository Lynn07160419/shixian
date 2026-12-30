/** 首页和事项详情的录入。 */

import { el, glyph, icon, isComposing } from '../dom.js';
import { toast, sheet } from '../ui.js';
import { go, entryPath } from '../router.js';
import { choiceMenu } from './choice-menu.js';
import { pickThreads } from './thread-picker.js';
import { pickOccurredAt } from './time-picker.js';
import { prepareFile, readableSize, kindOf, isImage } from '../media.js';
import { quickDates } from './date-tools.js';
import { suggestedDay, dayName } from '../planning.js';
import { dueLabel, momentLabel, shortDate } from '../format.js';
import * as repo from '../repo.js';
import { getDraft, saveDraft, hasDraft, getDraftTarget, saveDraftTarget } from '../drafts.js';

/** 输入框随内容长高 */
function autogrow(node, max = 200) {
  const fit = () => {
    node.style.height = 'auto';
    const border = node.offsetHeight - node.clientHeight;
    node.style.height = `${Math.min(node.scrollHeight + border, max)}px`;
  };
  node.addEventListener('input', fit);
  return fit;
}

/**
 * 附件暂存区：文件先压好放进内存，等这行字提交时一起落库。
 * 返回 { node, list, add, take, isEmpty, render }
 */
function fileTray({ compact = false, list = [], onChange } = {}) {
  const node = el('div', { class: compact ? 'tray tray--compact' : 'tray' });

  function render() {
    node.replaceChildren();
    node.style.display = list.length ? '' : 'none';

    list.forEach((item) => {
      const thumb = item.previewUrl
        ? el('img', { src: item.previewUrl, alt: '', class: 'tray__thumb' })
        : el('span', { class: 'tray__kind', text: kindOf(item.mime) });

      node.appendChild(
        el('div', { class: `tray__item${item.busy ? ' is-busy' : ''}` }, [
          thumb,
          el('div', { class: 'tray__meta' }, [
            el('div', { class: 'tray__name', text: item.name }),
            el('div', { class: 'tray__size', text: item.busy ? '处理中…' : readableSize(item.size) }),
          ]),
          el('button', {
            class: 'chip__x',
            type: 'button',
            html: icon.x,
            'aria-label': `移除 ${item.name}`,
            onClick: () => {
              const i = list.indexOf(item);
              if (i >= 0) list.splice(i, 1);
              if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
              render();
              onChange?.();
            },
          }),
        ])
      );
    });
  }

  render();

  return {
    node,
    list,
    render,
    isEmpty: () => list.length === 0,
    busy: () => list.some((x) => x.busy),
    clear() {
      for (const item of list) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      list.length = 0;
      render();
    },
  };
}

/** 把 File 塞进暂存区；压缩是异步的，先占位再回填 */
async function absorb(files, tray, { onChange } = {}) {
  const items = Array.from(files, (file) => ({ file, name: file.name, mime: file.type, size: file.size, blob: null, busy: true, previewUrl: null }));
  tray.list.push(...items);
  tray.render();
  onChange?.();
  for (const item of items) {
    try {
      const ready = await prepareFile(item.file);
      if (!tray.list.includes(item)) continue;
      Object.assign(item, ready);
      delete item.file;
      if (isImage(ready.blob)) item.previewUrl = URL.createObjectURL(ready.blob);
    } catch (err) {
      const i = tray.list.indexOf(item);
      if (i >= 0) tray.list.splice(i, 1);
      toast(err.message || '这个文件读不了');
    } finally {
      item.busy = false;
      tray.render();
      onChange?.();
    }
  }
}

/**
 * 「这条是什么时候的事」控件。
 * 默认是现在，不打扰人；点开可以往回选 —— 补记时时间线才不会错位。
 */
function whenControl({ value = null, onChange, label = '时间' } = {}) {
  let iso = value;

  const btn = el('button', {
    class: 'chip-add',
    type: 'button',
    'aria-label': '设置发生时间', 'aria-haspopup': 'dialog',
  }, [el('span', { class: 'when-ico', html: icon.clock, 'aria-hidden': 'true' }), label]);

  const chipText = el('span', { class: 'when-chip__text' });
  const chipX = el('button', { class: 'chip__x', type: 'button', html: icon.x, 'aria-label': '改回现在' });
  const chip = el('div', { class: 'when-chip' }, [
    el('span', { class: 'when-chip__tag', text: '补记' }),
    chipText,
    chipX,
  ]);
  function render() {
    chip.hidden = !iso;
    chipText.textContent = iso ? momentLabel(iso) : '';
  }

  function set(v) {
    iso = v;
    render();
    onChange?.();
  }

  btn.addEventListener('click', async () => {
    const v = await pickOccurredAt({ value: iso });
    if (v === null) return; // 取消＝不改
    set(v);
  });
  chipX.addEventListener('click', () => set(null));

  render();
  return { btn, chip, value: () => iso, reset: () => set(null) };
}

function dueControl(value, onChange) {
  let due = value || null;
  const button = el('button', {
    class: 'chip-add', type: 'button', 'aria-haspopup': 'dialog',
    onClick: () => {
      const input = el('input', { class: 'field', type: 'date', value: due || '', 'aria-label': '待办截止日' });
      const dialog = sheet({
        title: '待办截止日',
        footer: ({ close }) => el('div', { class: 'row' }, [
          el('button', { class: 'btn grow', text: '取消', onClick: close }),
          el('button', { class: 'btn btn--primary grow', text: '确定', onClick: () => { set(input.value || null); close(); } }),
        ]),
      });
      dialog.body.append(input, quickDates(input));
      if (due) dialog.body.appendChild(el('button', {
        class: 'text-link', text: '清除日期', onClick: () => { set(null); dialog.close(); },
      }));
    },
  });
  function set(next) { due = next; render(); onChange(); }
  function render() {
    button.replaceChildren(glyph('calendar'), due ? dueLabel(due) : '截止日');
    button.setAttribute('aria-label', due ? `截止日，${dueLabel(due)}` : '截止日');
  }
  render();
  return { button, value: () => due, reset: () => set(null), set };
}

/** 创建隐藏的文件选择器 */
function makePicker(onFiles, { accept = '', capture = false } = {}) {
  // 不能用 display:none —— iOS Safari 上对隐藏的 input 调 click() 不弹框
  const input = el('input', {
    type: 'file',
    multiple: true,
    tabIndex: -1,
    'aria-hidden': 'true',
    accept,
    style: {
      position: 'absolute',
      width: '1px',
      height: '1px',
      opacity: '0',
      pointerEvents: 'none',
      left: '-9999px',
    },
  });
  if (capture) input.setAttribute('capture', 'environment');
  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []);
    input.value = ''; // 允许重复选同一个文件
    if (files.length) await onFiles(files);
  });
  return input;
}

/** 从剪贴板粘贴时把图捞出来（微信截图直接 Ctrl+V） */
function bindPaste(node, handler) {
  node.addEventListener('paste', async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const files = items
      .filter((i) => i.kind === 'file')
      .map((i) => i.getAsFile())
      .filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    await handler(files);
  });
}

/** 首页和详情共用草稿与保存流程。 */
function createComposer({ threadId = null, kind = 'progress', scope = null, onSaved } = {}) {
  const home = threadId === null;
  const todoOnly = kind === 'todo';
  const key = home ? 'home' : `${todoOnly ? 'todo' : 'thread'}:${threadId}`;
  const draft = getDraft(key);
  const notifyFiles = () => draft.notifyFiles?.();
  const chosen = home ? draft.threadIds.map((id) => repo.getThread(id)).filter(Boolean) : [];
  let saving = false;
  const input = el('textarea', {
    class: 'compose__input', rows: 1, value: draft.content,
    placeholder: home ? '记下进展或待办…' : todoOnly ? '写下下一步要做什么…' : '写下最新进展…',
    'aria-label': home ? '记录内容' : todoOnly ? '新增待办内容' : '这件事的新进展',
  });
  const tray = todoOnly ? null : fileTray({ compact: !home, list: draft.files, onChange: notifyFiles });
  const when = todoOnly ? null : whenControl({ value: draft.occurredAt, onChange: sync, label: '发生时间' });
  const due = home || todoOnly ? dueControl(draft.dueDate, sync) : null;
  const chips = home ? el('div', { class: 'compose__chosen row wrap' }) : null;
  const pickBtn = home ? el('button', { class: 'chip-add compose__pick', type: 'button', text: '归到事项', 'aria-haspopup': 'dialog' }) : null;
  pickBtn?.prepend(glyph('folder'));
  const suggestion = due ? el('button', {
    class: 'date-suggestion', type: 'button', hidden: true,
    onClick: () => { due.set(suggestion.value); input.focus(); },
  }) : null;
  const attachBtn = todoOnly ? null : el('button', {
    class: 'chip-add', type: 'button', 'aria-label': '加图片或文件',
  }, [el('span', { class: 'when-ico', html: icon.paperclip, 'aria-hidden': 'true' }), '附件']);
  const saveBtn = todoOnly ? null : el('button', {
    class: 'btn btn--primary compose__save', type: 'button',
    'aria-keyshortcuts': home ? null : 'Meta+Enter Control+Enter',
    onClick: () => submit('progress'),
  });
  const todoBtn = due ? el('button', {
    class: 'btn btn--primary compose__save', type: 'button', text: home ? '存为待办' : '添加待办',
    'aria-keyshortcuts': home ? null : 'Meta+Enter Control+Enter',
    onClick: () => submit('todo'),
  }) : null;
  const picker = tray ? makePicker(async (files) => { await absorb(files, tray, { onChange: notifyFiles }); }) : null;
  const fileHint = tray ? el('p', { class: 'tiny muted compose__file-hint', role: 'status', hidden: true }) : null;
  const attachmentNote = home ? el('p', {
    class: 'tiny muted compose__file-hint', id: 'home-attachment-note', text: '附件随进展保存。移除附件后可存为待办。', hidden: true,
  }) : null;
  const options = el('div', { class: 'compose__options', role: 'group', 'aria-label': todoOnly ? '待办选项' : '记录选项' }, [
    pickBtn, when?.btn, due?.button, attachBtn,
  ]);
  const actions = el('div', { class: 'compose__actions', role: home ? 'group' : null, 'aria-label': home ? '保存为' : null }, [saveBtn, todoBtn]);
  const bar = el('div', { class: 'compose__bar' }, [options, picker, actions]);
  const root = el('div', { class: home ? 'compose compose--home' : 'compose compose--detail' }, [
    scope, input, suggestion, chips, when?.chip, tray?.node, fileHint, attachmentNote, bar,
  ]);
  const fit = autogrow(input, 180);

  function sync() {
    chips?.replaceChildren();
    for (const thread of chosen) chips.appendChild(el('span', { class: 'chip' }, [
      el('span', { text: thread.title, class: 'chip__label' }),
      el('button', {
        class: 'chip__x', type: 'button', html: icon.x, 'aria-label': `移除 ${thread.title}`,
        onClick: () => { chosen.splice(chosen.indexOf(thread), 1); sync(); },
      }),
    ]));
    if (chips) chips.hidden = !chosen.length;
    draft.content = input.value;
    draft.threadIds = chosen.map((t) => t.id);
    if (when) draft.occurredAt = when.value();
    if (due) {
      draft.dueDate = due.value() || '';
      const date = !draft.dueDate && !draft.files.length && suggestedDay(draft.content);
      suggestion.hidden = !date;
      if (date) {
        suggestion.value = date;
        suggestion.title = dayName(date);
        suggestion.textContent = `设为 ${shortDate(date)} 截止`;
      }
    }
    saveDraft(key, draft);
    if (fileHint) {
      fileHint.hidden = !draft.missingFiles;
      fileHint.textContent = draft.missingFiles ? `刷新前的 ${draft.missingFiles} 个附件需重新选择。` : '';
    }
    root.dataset.dirty = String(!!(draft.content || draft.files.length || draft.threadIds.length || draft.occurredAt || draft.dueDate));
    const preparingFiles = !!tray?.busy();
    const hasFiles = !!tray && !tray.isEmpty();
    const hasText = !!input.value.trim();
    root.setAttribute('aria-busy', String(saving || preparingFiles));
    if (saveBtn) {
      saveBtn.textContent = home ? '存为进展' : preparingFiles ? '处理附件…' : saving ? '保存中…' : '保存进展';
      saveBtn.disabled = saving || preparingFiles || (!hasText && !hasFiles);
    }
    if (todoBtn) {
      todoBtn.disabled = saving || !hasText || hasFiles;
      todoBtn.textContent = home ? '存为待办' : '添加待办';
    }
    if (attachmentNote) {
      attachmentNote.hidden = !hasFiles;
      if (hasFiles) todoBtn.setAttribute('aria-describedby', attachmentNote.id);
      else todoBtn.removeAttribute('aria-describedby');
    }
  }
  function lock(value) {
    for (const control of root.querySelectorAll('button, textarea, input')) control.disabled = value;
  }
  async function submit(type) {
    const recordingTodo = type === 'todo';
    if (saving || (recordingTodo ? todoBtn : saveBtn).disabled) return;
    const content = input.value.trim();
    const restoreFocus = root.contains(document.activeElement);
    saving = true;
    try {
      let ownerId = home ? chosen[0]?.id ?? null : threadId;
      if (home && recordingTodo && (chosen.length > 1 || chosen[0]?.status === 'done')) {
        const ids = await pickThreads({ single: true, title: '选一个待办归属' });
        if (!ids || !root.isConnected) return;
        ownerId = ids[0] ?? null;
      }
      sync();
      lock(true);
      if (recordingTodo) {
        const title = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(' ');
        const todo = await repo.addTodo(ownerId, title, due.value());
        const owner = repo.getThread(todo.thread_id);
        clearDraft();
        onSaved?.({ todo });
        const link = home && owner ? {
          action: '查看待办', onAction: () => go(`/thread/${owner.id}/todos?todo=${todo.id}`), duration: 5500,
        } : null;
        toast(owner ? `待办已加到「${owner.title}」` : '已添加到首页待办', { ...link, reaction: 'ok' });
        return;
      }
      const ids = home ? chosen.map((t) => t.id) : [threadId];
      const backfillAt = when.value();
      const attachmentCount = tray.list.length;
      const entry = await repo.recordEntry({ content, threadIds: ids, occurredAt: backfillAt, attachments: [...tray.list] });
      clearDraft();
      onSaved?.({ entry, threadIds: ids });
      const names = ids.map((id) => repo.getThread(id)?.title).filter(Boolean);
      const where = names.length ? `已记到「${names[0]}」${names.length > 1 ? `等 ${names.length} 条事线` : ''}` : '已存进收件箱';
      const whenNote = backfillAt ? `，记在${momentLabel(backfillAt)}` : '';
      const message = `${where}${whenNote}${attachmentCount ? `，含 ${attachmentCount} 个附件` : ''}`;
      const link = home && ids.length ? {
        action: '查看记录', onAction: () => go(entryPath(entry.id, ids[0])), duration: 5500,
      } : undefined;
      toast(message, { ...link, reaction: 'wink' });
    } catch (error) { toast(error.message || '没存上，内容已保留，请重试'); }
    finally {
      saving = false; lock(false); sync();
      if (restoreFocus && root.isConnected && document.activeElement === document.body) input.focus({ preventScroll: true });
    }
  }
  function clearDraft() {
    tray?.clear();
    draft.missingFiles = 0;
    input.value = '';
    chosen.length = 0;
    when?.reset();
    due?.reset();
    fit();
  }
  pickBtn?.addEventListener('click', async () => {
    const ids = await pickThreads({ selected: chosen.map((t) => t.id) });
    if (!ids) return;
    chosen.splice(0, chosen.length, ...ids.map((id) => repo.getThread(id)).filter(Boolean));
    sync();
    input.focus();
  });
  attachBtn?.addEventListener('click', () => picker.click());
  if (tray) bindPaste(input, async (files) => { if (!saving) await absorb(files, tray, { onChange: notifyFiles }); });
  input.addEventListener('input', sync);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isComposing(event)) {
      event.preventDefault();
      if (home) [saveBtn, todoBtn].find((button) => !button.disabled)?.focus();
      else submit(kind);
    }
  });
  if (tray) draft.notifyFiles = () => {
    if (tray.list.some((item) => item.blob)) draft.missingFiles = 0;
    tray.render(); sync();
  };
  sync();
  requestAnimationFrame(fit);
  return { node: root, refreshTargets() {
    const current = chosen.map((thread) => repo.getThread(thread.id)).filter(Boolean);
    chosen.splice(0, chosen.length, ...current);
    sync();
  } };
}
export function composerCard(options) { return createComposer(options); }

/** 详情的录入框；进展和待办的草稿分别按归属保存。 */
export function threadComposer(thread, { kind = 'progress', onSaved } = {}) {
  const key = (id) => `${kind === 'todo' ? 'todo' : 'thread'}:${id}`;
  const targetKey = kind === 'todo' ? key(thread.id) : thread.id;
  const hasContent = (id) => hasDraft(key(id)) || !!getDraft(key(id)).dueDate;
  let choices = [thread, ...thread.children];
  const drafts = choices.filter((item) => hasContent(item.id));
  const previous = getDraftTarget(targetKey);
  let target = drafts.some((item) => item.id === previous) ? previous : drafts.length === 1 ? drafts[0].id : thread.id;
  let mountedFor = null;
  const slot = el('div');
  const menu = choiceMenu({ label: '录入到', onSelect: (value) => {
    target = Number(value);
    saveDraftTarget(targetKey, target);
    labelDrafts();
    mount();
  } });
  const scope = el('div', { class: 'compose-scope' }, [el('span', { text: '录入到' }), menu.node]);

  function labelDrafts() {
    menu.setChoices(choices.map((item, i) => [
      item.id, `${i === 0 ? '主事项' : item.title}${item.id !== target && hasContent(item.id) ? ' · 有草稿' : ''}`,
    ]), target);
    scope.hidden = choices.length < 2;
  }
  function mount() {
    mountedFor = target;
    slot.replaceChildren(createComposer({ threadId: target, kind, scope, onSaved }).node);
  }
  function refresh(next) {
    choices = [next, ...next.children];
    if (!choices.some((item) => item.id === target)) target = next.id;
    labelDrafts();
    if (target !== mountedFor) mount();
  }
  refresh(thread);
  return { node: slot, refresh };
}
