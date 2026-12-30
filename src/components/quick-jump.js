/**
 * 搜索与跳转：在任何页面按 ⌘K / Ctrl+K 或「/」打开，输入几个字直达事项、子事线或页面。
 * 同时同几件事并行推进时，最大的成本是「切换」：这里把切换压到一次按键 + 几个字。
 */
import { el, icon, glyph } from '../dom.js';
import { sheet } from '../ui.js';
import * as repo from '../repo.js';
import { go, todoPath, schedulePath } from '../router.js';
import { sharedMode } from '../sync.js';
import { STATUS_LABEL } from './work-status.js';
import { dueLabel, dueTone } from '../format.js';

const RECENT_KEY = 'shixian:recent-threads';
const RECENT_SHOWN = 6;
const MATCH_LIMIT = 12;
let current = null;
let listNumber = 0;

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const modKey = isMac ? '⌘' : 'Ctrl ';

/* ── 最近打开：存在本机浏览器里，读写失败（无痕模式等）也不影响使用 ── */
/** 最近打开过的事项编号，越新越靠前。搜索页也用它。 */
export function recentThreadIds() { return readRecent(); }
function readRecent() {
  try {
    const ids = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(ids) ? ids.filter(Number.isInteger) : [];
  } catch { return []; }
}
function rememberThread(id) {
  const value = Number(id);
  if (!Number.isInteger(value)) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([value, ...readRecent().filter((x) => x !== value)].slice(0, 20))); }
  catch { /* 记不住也能跳转 */ }
}
function trackRoute() {
  const found = /^#\/thread\/(\d+)/.exec(location.hash);
  if (found) rememberThread(found[1]);
}

/* ── 数据：所有事项连同子事线，子事线带上它的主事项 ── */
function allThreads() {
  const rows = [];
  for (const top of repo.listThreads({ includeDone: true })) {
    rows.push({ thread: top, parent: null });
    for (const child of top.children || []) rows.push({ thread: child, parent: top });
  }
  return rows;
}

function rank(rows, query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const first = tokens[0];
  const found = [];
  for (const row of rows) {
    const title = row.thread.title.toLowerCase();
    const parent = (row.parent?.title || '').toLowerCase();
    const who = (row.thread.counterpart || '').toLowerCase();
    const all = `${parent} ${title} ${who}`;
    if (!tokens.every((token) => all.includes(token))) continue;
    const score = title.startsWith(first) ? 0 : title.includes(first) ? 1 : parent.includes(first) ? 2 : 3;
    found.push({ ...row, score, byPerson: score === 3 });
  }
  return found.sort((a, b) => a.score - b.score
    || (a.thread.status === 'done') - (b.thread.status === 'done')
    || (b.thread.last_activity_at || '').localeCompare(a.thread.last_activity_at || ''));
}

function pages() {
  const today = repo.todayYmd();
  return [
    { label: '首页', hint: '手头的事', path: '/', words: '首页 手头的事 主页' },
    { label: '待办清单', hint: '按截止日查看所有待办', path: '/tasks', words: '待办 待办清单 到期 逾期' },
    { label: '收件箱', hint: '还没归类的记录', path: '/inbox', words: '收件箱 未归类' },
    { label: '安排表', hint: '今天的全天安排', path: `/schedules?date=${today}`, words: '安排表 今天 日程 计划' },
    sharedMode ? { label: '课表', hint: '课程和有事时间', path: `/timetable?date=${today}`, words: '课表 课程 上课' } : null,
    sharedMode ? { label: '对话', hint: '让 AI 帮你记录和安排', path: '/assistant', words: '对话 ai 助手 聊天' } : null,
    { label: sharedMode ? '设置' : '设置与备份', hint: '导出与恢复', path: '/settings', words: '设置 备份 导出 恢复' },
  ].filter(Boolean);
}

/* ── 渲染 ── */
function highlight(text, query) {
  const token = query.trim().toLowerCase().split(/\s+/).find((part) => part && text.toLowerCase().includes(part));
  if (!token) return [text];
  const at = text.toLowerCase().indexOf(token);
  return [text.slice(0, at), el('mark', { class: 'jump__hit', text: text.slice(at, at + token.length) }), text.slice(at + token.length)];
}

function threadMeta(thread, byPerson) {
  if (byPerson && thread.counterpart) return el('span', { class: 'jump__meta', text: `相关人 ${thread.counterpart}` });
  if (thread.status === 'done') return el('span', { class: 'jump__meta', text: '已完结' });
  if (thread.due_date) return el('span', { class: 'jump__meta', dataset: { tone: dueTone(thread.due_date) }, text: dueLabel(thread.due_date) });
  if (thread.status === 'waiting') return el('span', { class: 'jump__meta', dataset: { tone: 'warn' }, text: STATUS_LABEL.waiting });
  return null;
}

export function openQuickJump() {
  if (current) return current;
  const listId = `jump-list-${++listNumber}`;
  const input = el('input', {
    class: 'field jump__input', type: 'text', autocomplete: 'off', enterkeyhint: 'go',
    placeholder: '搜事项、待办、安排、相关人或页面',
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': listId, 'aria-autocomplete': 'list', 'aria-label': '搜索与跳转',
  });
  const list = el('div', { class: 'jump__list', id: listId, role: 'listbox', 'aria-label': '跳转目标' });
  const empty = el('p', { class: 'jump__empty', role: 'status' });
  const foot = el('div', { class: 'jump__keys', 'aria-hidden': 'true' }, [
    el('span', {}, [el('kbd', { text: '↑' }), el('kbd', { text: '↓' }), ' 选择']),
    el('span', {}, [el('kbd', { text: 'Enter' }), ' 打开']),
    el('span', {}, [el('kbd', { text: 'Esc' }), ' 关闭']),
  ]);
  const dialog = sheet({ title: '搜索与跳转', footer: foot, onClose: () => { current = null; } });
  dialog.panel.classList.add('sheet--jump');
  dialog.body.append(input, list, empty);

  let options = [];
  let active = 0;

  function option({ id, onPick, children }) {
    const node = el('div', {
      class: 'jump__option', role: 'option', id: `${listId}-${id}`, 'aria-selected': 'false',
      onMousedown: (event) => event.preventDefault(), // 焦点留在输入框，键盘可以接着选
      onMousemove: () => { const index = options.indexOf(node); if (index !== active) setActive(index, false); },
      onClick: () => pick(onPick),
    }, children);
    node.pick = onPick;
    options.push(node);
    return node;
  }
  function group(label, nodes) {
    if (!nodes.length) return [];
    return [el('div', { class: 'jump__group', role: 'presentation', text: label }), ...nodes];
  }
  function threadOption({ thread, parent, byPerson }, query) {
    return option({
      id: `t${thread.id}`,
      onPick: () => go(`/thread/${thread.id}`),
      children: [
        el('span', { class: 'status-dot jump__dot', dataset: { status: thread.status }, 'aria-hidden': 'true' }),
        el('span', { class: 'jump__name' }, [
          parent ? el('span', { class: 'jump__parent' }, [...highlight(parent.title, query), el('span', { class: 'jump__sep', text: ' › ' })]) : null,
          el('span', { class: 'jump__title' }, highlight(thread.title, query)),
        ]),
        threadMeta(thread, byPerson),
        el('span', { class: 'visually-hidden', text: `，${STATUS_LABEL[thread.status] || ''}` }),
      ],
    });
  }
  function pageOption(page, query) {
    return option({
      id: `p${page.path.replace(/\W+/g, '-')}`,
      onPick: () => go(page.path),
      children: [
        el('span', { class: 'jump__icon', 'aria-hidden': 'true', html: icon.arrow }),
        el('span', { class: 'jump__name' }, [el('span', { class: 'jump__title' }, highlight(page.label, query))]),
        el('span', { class: 'jump__meta', text: page.hint }),
      ],
    });
  }

  function paint() {
    const query = input.value.trim();
    options = [];
    const rows = allThreads();
    let nodes;
    if (!query) {
      const byId = new Map(rows.map((row) => [row.thread.id, row]));
      const recent = readRecent().map((id) => byId.get(id)).filter(Boolean).slice(0, RECENT_SHOWN);
      const seen = new Set(recent.map((row) => row.thread.id));
      const inProgress = rows.filter((row) => !row.parent && row.thread.status !== 'done' && !seen.has(row.thread.id)).slice(0, 8);
      nodes = [
        ...group('最近打开', recent.map((row) => threadOption(row, ''))),
        ...group('在办事项', inProgress.map((row) => threadOption(row, ''))),
        ...group('页面', pages().map((page) => pageOption(page, ''))),
      ];
    } else {
      const lower = query.toLowerCase();
      const matched = rank(rows, query).slice(0, MATCH_LIMIT);
      const tasks = repo.listTodos({ keyword: query, includeArchived: true }).slice(0, 6);
      const plans = repo.searchSchedules(query, 5);
      const pageHits = pages().filter((page) => page.words.toLowerCase().includes(lower) || page.label.toLowerCase().includes(lower));
      nodes = [
        ...group('事项', matched.map((row) => threadOption(row, query))),
        ...group('待办', tasks.map(todo => option({
          id: `todo${todo.id}`, onPick: () => go(todoPath(todo)),
          children: [glyph('tasks'), el('span', { class: 'jump__name' }, [
            el('span', { class: 'jump__title' }, highlight(todo.title, query)),
          ]), el('span', { class: 'jump__meta', text: todo.done ? '已完成' : repo.getThread(todo.thread_id)?.title || '随手待办' })],
        }))),
        ...group('安排', plans.map(hit => option({
          id: `plan${hit.id}-${hit.index}`, onPick: () => go(schedulePath(hit)),
          children: [glyph('calendar'), el('span', { class: 'jump__name' }, [
            el('span', { class: 'jump__title' }, highlight(hit.title, query)),
          ]), el('span', { class: 'jump__meta', text: [hit.date, hit.time].filter(Boolean).join(' ') })],
        }))),
        ...group('页面', pageHits.map((page) => pageOption(page, query))),
        ...group('记录', [option({
          id: 'search',
          onPick: () => go(`/search?q=${encodeURIComponent(query)}`),
          children: [
            el('span', { class: 'jump__icon', 'aria-hidden': 'true', html: icon.search }),
            el('span', { class: 'jump__name' }, [el('span', { class: 'jump__title', text: `在全部进展和附件里搜索「${query}」` })]),
          ],
        })]),
      ];
    }
    list.replaceChildren(...nodes);
    empty.textContent = query && options.length === 1 ? '按 Enter 搜索进展和附件。' : '';
    setActive(0, true);
  }

  function setActive(index, scroll) {
    if (!options.length) { input.removeAttribute('aria-activedescendant'); return; }
    active = (index + options.length) % options.length;
    options.forEach((node, i) => {
      node.classList.toggle('is-active', i === active);
      node.setAttribute('aria-selected', String(i === active));
    });
    input.setAttribute('aria-activedescendant', options[active].id);
    if (scroll) options[active].scrollIntoView({ block: 'nearest' });
  }

  function pick(run) {
    dialog.close();
    run();
  }

  input.addEventListener('input', paint);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n')) { event.preventDefault(); setActive(active + 1, true); }
    else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p')) { event.preventDefault(); setActive(active - 1, true); }
    else if (event.key === 'Enter') { event.preventDefault(); const target = options[active]; if (target) pick(target.pick); }
  });

  paint();
  current = dialog;
  return dialog;
}

/* ── 快捷键说明 ── */
export function openShortcutHelp() {
  if (document.querySelector('.sheet')) return null;
  const row = (keys, text) => el('div', { class: 'keys-row' }, [
    el('span', { class: 'keys-row__keys' }, keys.flatMap((key, i) => [i ? el('span', { class: 'keys-row__or', text: '或' }) : null, el('kbd', { text: key })]).filter(Boolean)),
    el('span', { class: 'keys-row__text', text }),
  ]);
  const dialog = sheet({ title: '快捷键', description: '在电脑上用键盘，几件事之间来回切换会快很多。正在输入文字时，单字母快捷键不会生效。' });
  dialog.body.append(el('div', { class: 'keys' }, [
    row([`${modKey}K`, '/'], '搜索事项、待办、安排或页面'),
    row(['N'], '开始写进展或待办'),
    row(['T'], '打开待办清单'),
    row(['D'], '打开今天的安排'),
    row([`${modKey}Enter`], '写完后保存：首页跳到「存为进展 / 存为待办」，详情页直接保存'),
    row(['Esc'], '关闭弹出的窗口'),
    row(['?'], '打开这张表'),
  ]));
  return dialog;
}

/* ── 全局快捷键 ── */
function focusWhenReady(selector, frames = 90) {
  const node = document.querySelector(selector);
  if (node && !node.disabled) { node.focus({ preventScroll: true }); node.scrollIntoView({ block: 'nearest' }); return; }
  if (frames > 0) requestAnimationFrame(() => focusWhenReady(selector, frames - 1));
}

function isTyping(target) {
  return !!target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

export function installShortcuts() {
  trackRoute();
  window.addEventListener('hashchange', trackRoute);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (current) current.close();
      else if (!document.querySelector('.sheet')) openQuickJump();
      return;
    }
    if (mod || event.altKey || isTyping(event.target)) return;
    if (document.querySelector('.sheet') || event.target?.closest?.('.choice-menu')) return;
    if (event.key === '/') {
      event.preventDefault();
      openQuickJump();
    } else if (!event.repeat && ['t', 'd'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      go(event.key.toLowerCase() === 't' ? '/tasks' : '/schedules');
    } else if (event.key === 'n' || event.key === 'N') {
      const box = document.querySelector('#app .compose textarea');
      if (box && !box.disabled) {
        event.preventDefault();
        box.focus({ preventScroll: true });
        box.scrollIntoView({ block: 'nearest' });
        return;
      }
      // 详情总览没有输入框：切到这件事的「进展记录」，光标直接落进输入框。
      const found = /^#\/thread\/(\d+)(?:\/todos)?(?:[/?]|$)/.exec(location.hash);
      if (!found) return;
      event.preventDefault();
      go(`/thread/${found[1]}/records`, { replace: true });
      focusWhenReady('#app .compose textarea');
    } else if (event.key === '?') {
      event.preventDefault();
      openShortcutHelp();
    }
  });
}
