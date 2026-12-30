/** hash 路由。静态托管没有 history fallback，所以全站必须走 hash。 */

import { nextGeneration, closeSheets, focusItem } from './ui.js';
import { closeChoiceMenu } from './components/choice-menu.js';
import * as repo from './repo.js';
import { sharedMode } from './sync.js';

const ROUTES = [
  { name: 'home', pattern: /^\/?$/, load: () => import('./pages/home.js') },
  { name: 'thread', pattern: /^\/thread\/(\d+)(?:\/(records|todos))?\/?$/, load: () => import('./pages/thread.js') },
  { name: 'tasks', pattern: /^\/tasks\/?$/, load: () => import('./pages/tasks.js') },
  { name: 'inbox', pattern: /^\/inbox\/?$/, load: () => import('./pages/inbox.js') },
  { name: 'search', pattern: /^\/search\/?$/, load: () => import('./pages/search.js') },
  { name: 'assistant', pattern: /^\/assistant\/?$/, load: () => import('./pages/assistant.js') },
  { name: 'schedules', pattern: /^\/schedules\/?$/, load: () => import('./pages/schedules.js') },
  { name: 'timetable', pattern: /^\/timetable\/?$/, load: () => import('./pages/timetable.js') },
  { name: 'settings', pattern: /^\/settings\/?$/, load: () => import('./pages/settings.js') },
];

let host = null;
let current = null;
let token = 0;

// 查询条件随网址保存；滚动位置与触发入口只在浏览器前进/后退时恢复。
const viewMemo = new Map();
let lastRaw = null;
let restoreScroll = false;
let nextDepth = null;
let nextFocusKey = null;

export function go(path, { replace = false, from = null } = {}) {
  const target = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (location.hash === target) return handle({ locate: true });
  nextFocusKey = from?.dataset.navKey || null;
  if (replace) {
    history.replaceState(history.state, '', target);
    handle();
  } else {
    nextDepth = (history.state?.shixianDepth || 0) + 1;
    location.hash = target;
  }
}

function readRoute() {
  const raw = location.hash.slice(1) || '/';
  const cut = raw.indexOf('?');
  return { raw, path: cut < 0 ? raw : raw.slice(0, cut), query: new URLSearchParams(cut < 0 ? '' : raw.slice(cut + 1)) };
}

/** 列表内改筛选或输入搜索词不新增历史项，也不重绘页面。 */
export function replaceRouteQuery(values) {
  if (!host) return;
  const { path, query } = readRoute();
  for (const [name, value] of Object.entries(values)) {
    if (value == null || value === '') query.delete(name);
    else query.set(name, value);
  }
  const next = `${path}${query.size ? `?${query}` : ''}`;
  history.replaceState(history.state, '', `#${next}`);
  lastRaw = next;
}

export function queryId(query, key) {
  const value = Number(query.get(key));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function entryPath(entryId, threadId = null, attachmentId = null) {
  const query = new URLSearchParams({ entry: String(entryId) });
  if (attachmentId) query.set('attachment', String(attachmentId));
  return `${threadId ? `/thread/${threadId}/records` : '/inbox'}?${query}`;
}

export function todoPath(todo) {
  return `${todo.thread_id ? `/thread/${todo.thread_id}/todos` : '/'}?todo=${todo.id}`;
}

export function schedulePath({ date, index = -1 }) {
  return `/schedules?date=${date}${index < 0 ? '' : '&slot=' + (index + 1)}`;
}

export function attentionPath(item) {
  if (!item.thread) return `/?todo=${item.todo.id}`;
  const parent = repo.parentOf(item.thread.id);
  const target = item.todo ? `?todo=${item.todo.id}` : parent ? `?branch=${item.thread.id}` : '';
  return `/thread/${parent?.id || item.thread.id}${target}`;
}

export function followLink(event, path) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go(path, { from: event.currentTarget });
}

export function back(fallback = '/') {
  if (history.state?.shixianDepth > 0) history.back();
  else go(fallback, { replace: true });
}

export function start(app) {
  host = app;
  history.scrollRestoration = 'manual';
  history.replaceState({ ...history.state, shixianDepth: history.state?.shixianDepth || 0 }, '', location.href);
  window.addEventListener('hashchange', () => handle());
  window.addEventListener('popstate', () => { if (nextDepth === null) restoreScroll = true; });
  return handle();
}

/** 数据变了但路由没变时，主动重绘 */
export function refresh() {
  return handle();
}

export function currentName() {
  return current?.name || null;
}

async function handle({ locate = false } = {}) {
  if (!host) return;

  const { raw, path, query } = readRoute();
  const samePage = lastRaw === raw;
  const previousScroll = window.scrollY;
  const previousFocusKey = document.activeElement?.dataset.navKey;
  const returning = restoreScroll;
  restoreScroll = false;
  if (nextDepth !== null) {
    history.replaceState({ ...history.state, shixianDepth: nextDepth }, '', location.href);
    nextDepth = null;
  }
  const myToken = ++token;

  if (lastRaw !== null && !samePage) {
    viewMemo.set(lastRaw, { scroll: previousScroll, key: nextFocusKey || document.activeElement?.dataset.navKey });
  }
  nextFocusKey = null;

  let matched = null;
  let params = [];
  for (const route of ROUTES) {
    const m = path.match(route.pattern);
    if (m) {
      matched = route;
      params = m.slice(1);
      break;
    }
  }

  if (!matched) {
    go('/', { replace: true });
    return;
  }

  const saved = returning ? viewMemo.get(raw) : null;
  const sameThread = current?.name === 'thread' && matched.name === 'thread' && current.params[0] === params[0];
  current?.mod?.destroy?.({ next: matched.name, params });
  closeChoiceMenu();
  closeSheets();
  current = null;

  // 新一页的图片地址归入这一代，等新 DOM 装好再把上一代的地址回收掉
  const collect = nextGeneration();

  const mod = await matched.load();
  if (myToken !== token) return;
  if (!samePage && !sharedMode) await repo.load();
  if (myToken !== token) return;

  const node = await mod.render({ params, query, locating: locate || (!samePage && !saved) });
  if (myToken !== token) return;

  host.classList.toggle('app--overview', ['home', 'thread', 'tasks', 'assistant', 'schedules'].includes(matched.name));
  host.dataset.page = matched.name;
  host.replaceChildren(node);
  current = { name: matched.name, mod, params };
  collect();

  lastRaw = raw;
  if (samePage && !locate) {
    window.scrollTo(0, previousScroll);
    if (previousFocusKey) [...host.querySelectorAll('[data-nav-key]')]
      .find(node => node.dataset.navKey === previousFocusKey)?.focus({ preventScroll: true });
    return;
  }
  window.scrollTo(0, saved?.scroll || 0);
  if (!saved && locateItem(query)) return;
  const keys = saved?.key ? [...host.querySelectorAll('[data-nav-key]')] : [];
  const source = keys.find((n) => n.dataset.navKey === saved?.key);
  if (source) {
    if (matched.name === 'search') source.classList.add('is-returned');
    focusItem(source, { scroll: 'nearest', mark: false });
    return;
  }
  (host.querySelector(sameThread ? '.detail-tabs [aria-pressed="true"]' : '[data-initial-focus]') || host).focus({ preventScroll: true });
}

function locateItem(query) {
  const slot = queryId(query, 'slot');
  if (slot) return focusItem(host.querySelector(`[data-schedule-item="${slot - 1}"]`)?.closest('tr'), { control: '.slot-edit' });
  const todo = queryId(query, 'todo');
  if (todo) return focusItem(host.querySelector(`[data-todo-id="${todo}"]`), { control: '[role="checkbox"]' });
  const branch = queryId(query, 'branch');
  if (branch) return focusItem(host.querySelector(`.work-lane[data-thread-id="${branch}"]`), { control: '.work-lane__link' });
  const entryId = queryId(query, 'entry');
  if (!entryId) return false;
  const entry = host.querySelector(`[data-entry-id="${entryId}"]`);
  const attachment = queryId(query, 'attachment');
  const file = attachment && entry?.querySelector(`[data-attachment-id="${attachment}"]`);
  return file ? focusItem(file, { control: 'button, a[href]' }) : focusItem(entry, { control: '.inbox-classify' });
}
