/** 通用 UI 部件：toast、抽屉、确认框。 */

import { el, clear, icon, isComposing } from './dom.js';
import { popCompanion } from './components/companion.js';

const layer = () => document.getElementById('layer');

let toastWrap = null;
let dismissPageToast = null;
let dismissReaction = null;

/** 将用户带到指定记录或待办；完成组里的项目也可以被定位。 */
export function focusItem(item, { control = null, scroll = true, mark = true, expand = true } = {}) {
  if (!item) return false;
  if (expand) for (let parent = item.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  const target = (control && item.querySelector(control)) || item;
  if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.tabIndex = -1;
  if (mark) item.classList.add('is-located');
  if (scroll) item.scrollIntoView({ block: scroll === 'nearest' ? 'nearest' : 'center', inline: 'nearest' });
  target.focus({ preventScroll: true });
  return true;
}

function pageFeedback() {
  if (!toastWrap?.isConnected) {
    toastWrap = el('div', { class: 'toast-wrap', role: 'status', 'aria-live': 'polite' });
    layer().appendChild(toastWrap);
  }
  // 详情页底部有输入条，toast 要抬起来，别压在输入框上
  toastWrap.classList.toggle('toast-wrap--raised', !!document.querySelector('.dock'));
  return toastWrap;
}

export function showReaction(face) {
  dismissReaction?.();
  dismissReaction = face && !sheets.length ? popCompanion(pageFeedback(), face) : null;
  return dismissReaction;
}

export function toast(message, { action, onAction, duration = 3200, reaction } = {}) {
  const feedback = sheets.at(-1)?.feedback;
  const node = el('div', { class: 'toast' }, [
    el('span', { text: message }),
    action ? el('button', { text: action, onClick: () => { onAction?.(); remove(); } }) : null,
  ]);
  if (feedback) feedback.replaceChildren(node);
  else {
    dismissPageToast?.(true);
    pageFeedback().appendChild(node);
    dismissPageToast = remove;
  }

  const stopReaction = showReaction(reaction);
  const timer = setTimeout(remove, duration);
  function remove(immediate = false) {
    stopReaction?.();
    clearTimeout(timer);
    if (immediate) { node.remove(); return; }
    node.classList.add('is-out');
    setTimeout(() => {
      node.remove();
      if (dismissPageToast === remove) dismissPageToast = null;
    }, 200);
  }
  node.addEventListener('click', (e) => { if (e.target === node) remove(); });
  return remove;
}

/**
 * 底部抽屉（桌面端为居中弹窗）
 * @returns {{ close: () => void, body: HTMLElement, foot: HTMLElement }}
 */
const sheets = [];
let sheetNumber = 0;
let previousOverflow = '';
export function closeSheets() { for (const item of [...sheets].reverse()) item.close(); }

export function sheet({ title = '', description = '', footer = null, onClose = null, canDismiss = () => true }) {
  dismissReaction?.();
  const trigger = document.activeElement;
  const titleId = `sheet-title-${++sheetNumber}`;
  const descriptionId = `${titleId}-description`;
  const scrim = el('div', { class: 'scrim', onClick: dismiss });
  const body = el('div', { class: 'sheet__body' });
  const feedback = el('div', { class: 'sheet__feedback', role: 'status', 'aria-live': 'polite' });
  const foot = el('div', { class: 'sheet__foot' });

  const panel = el('div', { class: 'sheet', role: 'dialog', tabIndex: -1, 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': description ? descriptionId : null }, [
    el('div', { class: 'sheet__head' }, [
      el('div', { class: 'grow' }, [
        el('div', { class: 'sheet__title', id: titleId, text: title }),
        description ? el('div', { class: 'small muted', id: descriptionId, text: description }) : null,
      ]),
      el('button', {
        class: 'iconbtn',
        'aria-label': '关闭',
        html: icon.x,
        onClick: dismiss,
      }),
    ]),
    body,
    feedback,
    footer === null ? null : foot,
  ]);

  if (footer) {
    foot.appendChild(typeof footer === 'function' ? footer({ close }) : footer);
  }

  if (!sheets.length) previousOverflow = document.body.style.overflow;
  const previous = sheets.at(-1);
  if (previous) previous.panel.inert = true;
  const item = { panel, close, feedback };
  scrim.style.zIndex = String(60 + sheets.length * 2);
  panel.style.zIndex = String(61 + sheets.length * 2);
  sheets.push(item);
  if (toastWrap) toastWrap.hidden = true;
  document.getElementById('app').inert = true;
  layer().appendChild(scrim);
  layer().appendChild(panel);
  document.body.style.overflow = 'hidden';

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    sheets.splice(sheets.indexOf(item), 1);
    const previous = sheets.at(-1);
    if (previous) previous.panel.inert = false;
    else {
      document.body.style.overflow = previousOverflow;
      document.getElementById('app').inert = false;
      if (toastWrap) toastWrap.hidden = false;
    }
    scrim.remove();
    panel.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
    if (trigger?.isConnected && !trigger.closest('[inert]')) trigger.focus({ preventScroll: true });
  }

  function dismiss() { if (canDismiss()) close(); }

  function onKey(e) {
    if (sheets.at(-1) !== item || isComposing(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); dismiss(); }
    if (e.key === 'Tab') {
      const nodes = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled):not([type="file"]), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
        .filter((node) => node.getClientRects().length);
      const target = e.shiftKey ? nodes.at(-1) : nodes[0];
      if (!nodes.length) { e.preventDefault(); panel.focus(); }
      else if (!panel.contains(document.activeElement) || document.activeElement === panel ||
        document.activeElement === (e.shiftKey ? nodes[0] : nodes.at(-1))) {
        e.preventDefault(); target.focus();
      }
    }
  }
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => {
    if (!closed && sheets.at(-1) === item) {
      (body.querySelector('input:not([type="file"]), textarea, select') || panel).focus({ preventScroll: true });
    }
  });

  return { close, body, foot, panel };
}

export function confirmDialog({ title, message, confirmText = '确定', danger = false, onConfirm }) {
  return new Promise((resolve) => {
    let done = false;
    let saving = false;
    const error = el('p', { class: 'form-error', role: 'alert' });
    const s = sheet({
      title,
      canDismiss: () => !saving,
      footer: ({ close }) =>
        el('div', { class: 'row' }, [
          el('button', { class: 'btn grow', text: '取消', onClick: () => { if (!saving) close(); } }),
          el('button', {
            class: `btn grow ${danger ? 'btn--danger' : 'btn--primary'}`,
            text: confirmText,
            onClick: onConfirm ? submit : () => { settle(true); close(); },
          }),
        ]),
      onClose: () => { if (!saving) settle(false); },
    });

    if (message) s.body.appendChild(el('p', { class: 'muted small', style: { paddingBottom: '12px', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }, text: message }));
    if (onConfirm) s.body.appendChild(error);

    async function submit() {
      if (saving || done) return;
      saving = true;
      const controls = s.panel.querySelectorAll('button');
      for (const button of controls) button.disabled = true;
      error.textContent = '';
      try {
        settle(await onConfirm() ?? true);
        s.close();
      } catch (err) {
        const message = err.message || '操作失败，请重试。';
        if (s.panel.isConnected) {
          error.textContent = message;
          s.panel.focus({ preventScroll: true });
        }
        else { toast(message); settle(false); }
      } finally { saving = false; for (const button of controls) button.disabled = false; }
    }

    function settle(v) {
      if (done) return;
      done = true;
      resolve(v);
    }
  });
}

/** 单行文本输入弹层 */
export function promptDialog({ title, description = '', placeholder = '', value = '', confirmText = '确定', multiline = false, required = true }) {
  return new Promise((resolve) => {
    let done = false;
    const input = multiline
      ? el('textarea', { class: 'field', placeholder, value, rows: 4, 'aria-label': title })
      : el('input', { class: 'field', placeholder, value, 'aria-label': title });

    const err = el('div', {
      class: 'tiny',
      style: { color: 'var(--danger)', paddingTop: '7px', display: 'none' },
    });

    function submit() {
      const v = input.value.trim();
      if (!v && required) {
        // 以前这里直接静默返回 null，用户会觉得「点了没反应」
        err.textContent = '还没写内容';
        err.style.display = 'block';
        input.classList.add('field--invalid');
        input.focus();
        return;
      }
      settle(v);
      s.close();
    }

    const s = sheet({
      title,
      description,
      footer: ({ close }) =>
        el('div', { class: 'row' }, [
          el('button', { class: 'btn grow', text: '取消', onClick: () => { settle(null); close(); } }),
          el('button', {
            class: 'btn btn--primary grow',
            text: confirmText,
            onClick: submit,
          }),
        ]),
      onClose: () => settle(null),
    });

    s.body.appendChild(input);
    s.body.appendChild(err);
    s.body.appendChild(el('div', { style: { height: '12px' } }));
    setTimeout(() => input.focus(), 60);

    input.addEventListener('input', () => {
      input.classList.remove('field--invalid');
      err.style.display = 'none';
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !multiline && !isComposing(e)) {
        e.preventDefault();
        submit();
      }
    });

    function settle(v) {
      if (done) return;
      done = true;
      resolve(v);
    }
  });
}

export function emptyState({ title, hint }) {
  return el('div', { class: 'empty' }, [
    el('div', { class: 'empty__title', text: title }),
    hint ? el('div', { class: 'empty__hint', text: hint }) : null,
  ]);
}

/**
 * 生成对象 URL。附件图片每次都新建一个，所以必须有人来回收，
 * 否则来回翻几十次事线，内存里会攒下几百张图的副本。
 */
let gen = 0;
const urls = new Map(); // url -> 创建时属于第几代

export function objectUrl(blob) {
  const url = URL.createObjectURL(blob);
  urls.set(url, gen);
  return url;
}

/**
 * 开一代新的：返回一个「回收这一代之前所有地址」的函数。
 * 用法是先拿 collect，重建完 DOM 再调 collect() —— 这时候旧节点已经从文档里摘掉，
 * 新节点用到的地址是在新代里创建的，不会被误杀。
 */
export function nextGeneration() {
  gen += 1;
  const keep = gen;
  return function collect() {
    for (const [u, g] of urls) {
      if (g < keep) {
        URL.revokeObjectURL(u);
        urls.delete(u);
      }
    }
  };
}

export function revokeAll() {
  for (const u of urls.keys()) URL.revokeObjectURL(u);
  urls.clear();
}

export { clear };
