/**
 * 业务数据层。
 *
 * 内存优先：启动时把五张表全量读进内存，之后的查询都在内存里跑，
 * 写入在跨表事务中完成，提交成功后才替换内存快照。个人工具量级（几千条）这样最省事也最快，
 * 而且能做关联查询 —— 这是关系型后端才有的能力，用 IndexedDB 裸查做不到。
 *
 * ⚠️ 这一层是「换后端」的唯一接缝。以后要把数据放到自己的服务器，
 * 只改这个文件的读写实现，pages/ 和 components/ 不用动。
 */

import * as idb from './db.js';
import { sharedMode, readSharedSnapshot, updateSharedSnapshot } from './sync.js';
import { validateSchedule } from './schedule-data.js';
import { ymd as todayYmd, addDays } from './format.js';

const STATUS = { active: '在推进', waiting: '等对方回话', done: '已完结' };

const state = {
  threads: [],
  entries: [],
  links: [],
  todos: [],
  attachments: [],
  schedules: [],
  loaded: false,
};

let writes = Promise.resolve();
let epoch = 0;
let indexes = null;
const threadCache = new Map();
const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('shixian:changes') : null;
export function onExternalChange(listener) {
  const receive = () => listener();
  changes?.addEventListener('message', receive);
  return () => changes?.removeEventListener('message', receive);
}
function index() {
  if (indexes) return indexes;
  const group = (rows, key, value = (row) => row) => {
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row[key])) map.set(row[key], []);
      map.get(row[key]).push(value(row));
    }
    return map;
  };
  indexes = {
    threads: new Map(state.threads.map((row) => [row.id, row])),
    entries: new Map(state.entries.map((row) => [row.id, row])),
    children: group(state.threads, 'parent_id'),
    todos: group(state.todos, 'thread_id'),
    todoById: new Map(state.todos.map((row) => [row.id, row])),
    attachments: group(state.attachments, 'entry_id'),
    entryIds: group(state.links, 'thread_id', (row) => row.entry_id),
    threadIds: group(state.links, 'entry_id', (row) => row.thread_id),
  };
  return indexes;
}

/* ── 内部工具 ───────────────────────────────────────────── */

function nowIso() {
  return new Date().toISOString();
}

// 安排和事项靠更新时间识别后续修改，同一毫秒的两次写入也要能区分。
function nextVersion(previous) {
  const last = Date.parse(previous?.updated_at);
  return Number.isFinite(last) ? new Date(Math.max(Date.now(), last + 1)).toISOString() : nowIso();
}

/**
 * 按发生时间倒序。同一毫秒（导入、连点两条）时用 id 兜底，
 * 否则顺序取决于数组原序，同一份数据每次刷新都可能不一样。
 */
function byOccurredDesc(a, b) {
  return b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id;
}

function nextId(data, table) {
  const id = data[table].reduce((max, row) => Math.max(max, row.id), data.sequences?.[table] || 0) + 1;
  data.sequences = { ...data.sequences, [table]: id };
  return id;
}
function replaceRow(data, table, row) {
  data[table] = data[table].map((old) => old.id === row.id ? row : old);
  return row;
}
function requireRow(data, table, id) {
  const row = data[table].find((item) => item.id === Number(id));
  if (!row) throw new Error(table === 'threads' ? '这条事线不在了，请重新选择' : '这条记录不在了');
  return row;
}
function titleText(title) {
  const value = String(title || '').trim();
  if (!value) throw new Error('还没写内容');
  return value;
}
function validDate(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || todayYmd(new Date(`${value}T12:00:00`)) !== value) {
    throw new Error('日期不正确');
  }
  return value;
}
function validTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('发生时间不正确');
  return date.toISOString();
}
function install(data) {
  Object.assign(state, data, { threads: data.threads.map(normalizeThread), loaded: true });
  indexes = null;
  threadCache.clear();
  epoch += 1;
}
function sharedSnapshot() {
  const { loaded, ...snapshot } = state;
  return snapshot;
}

function mutate(change, expectedRevision) {
  const task = writes.then(async () => {
    try {
      const checked = (data, revision = data.revision) => {
        if (expectedRevision !== undefined && expectedRevision !== revision) {
          throw new Error('记录刚有更新，请重新读取后再操作。');
        }
        return change(data, revision);
      };
      const { data, result } = await (sharedMode ? updateSharedSnapshot(sharedSnapshot(), checked) : idb.updateSnapshot(checked));
      install(data);
      changes?.postMessage(data.revision);
      return result;
    } catch (error) {
      if (!sharedMode && /preparing Blob\/File data/i.test(error?.message || '')) {
        throw new Error('这个窗口无法在本地保存附件。请换用普通窗口，或移除附件后再保存。');
      }
      if (error?.name === 'QuotaExceededError' || /quota/i.test(error?.message || '')) {
        throw new Error('本地空间不足，这次没有保存。输入内容还在，请先腾出空间再试。');
      }
      throw error;
    }
  });
  writes = task.catch(() => {});
  return task;
}
function checkParent(data, id, parentId) {
  if (!parentId) return;
  if (id === parentId) throw new Error('不能挂到自己下面');
  const parent = requireRow(data, 'threads', parentId);
  if (parent.parent_id || data.threads.some((t) => t.parent_id === id)) {
    throw new Error('分支最多两层，请挂到主线下面');
  }
}
function recalcActivity(data, threadIds) {
  for (const id of new Set(threadIds)) {
    const thread = data.threads.find((t) => t.id === id);
    if (!thread) continue;
    const ids = new Set(data.links.filter((l) => l.thread_id === id).map((l) => l.entry_id));
    const last = data.entries.filter((e) => ids.has(e.id)).sort(byOccurredDesc)[0];
    replaceRow(data, 'threads', { ...thread, last_activity_at: last?.occurred_at || thread.created_at });
  }
}
function addLinks(data, entryId, threadIds) {
  for (const id of new Set(threadIds.map(Number))) {
    requireRow(data, 'threads', id);
    if (!data.links.some((l) => l.entry_id === entryId && l.thread_id === id)) {
      data.links = [...data.links, { entry_id: entryId, thread_id: id }];
    }
  }
  recalcActivity(data, threadIds.map(Number));
}

function normalizeThread(row) {
  return {
    status: 'active',
    due_date: null,
    counterpart: '',
    note: '',
    closed_at: null,
    parent_id: null,
    waiting_since: null,
    ...row,
  };
}

/**
 * 分支只做一层。
 * 一件事下面分几路走是常态；分支再分叉，说明那本来就是两件独立的事，
 * 该拆成两条线，而不是继续往下套 —— 层数一多，首页和汇总都会失去意义。
 */
export function childrenOf(threadId) {
  const id = Number(threadId);
  return index().children.get(id) || [];
}

export function parentOf(threadId) {
  const t = index().threads.get(Number(threadId));
  return t?.parent_id ? index().threads.get(t.parent_id) || null : null;
}

/**
 * 对外显示的状态。
 * 有分支时由分支算出来：全完结才算完结，有一路在推进就是推进中，
 * 否则就是都在等 —— 让父线自己再设一个状态，只会和分支打架。
 */
export function effectiveStatus(t, depth = 0) {
  const kids = depth > 2 ? [] : childrenOf(t.id);
  if (!kids.length) return t.status;
  if (kids.every((k) => effectiveStatus(k, depth + 1) === 'done')) return 'done';
  if (kids.some((k) => effectiveStatus(k, depth + 1) === 'active')) return 'active';
  return 'waiting';
}

/** 某条事线连带它所有分支下的 entry id 集合（父子都挂了同一条时自动去重） */
function collectEntryIds(threadId, depth = 0) {
  const ids = new Set(entryIdsOfThread(threadId));
  if (depth < 3) {
    for (const kid of childrenOf(threadId)) {
      for (const id of collectEntryIds(kid.id, depth + 1)) ids.add(id);
    }
  }
  return ids;
}

/** 某条事线关联的 entry id 集合 */
function entryIdsOfThread(threadId) {
  return index().entryIds.get(threadId) || [];
}

/** 某条 entry 关联的事线 id 集合 */
function threadIdsOfEntry(entryId) {
  return index().threadIds.get(entryId) || [];
}

/* ── 生命周期 ───────────────────────────────────────────── */

export async function load() {
  const pending = writes;
  await pending;
  const before = epoch;
  const data = sharedMode ? await readSharedSnapshot(sharedSnapshot()) : await idb.readSnapshot();
  if (data && epoch === before && writes === pending) install(data);
  return state;
}
export function revision() { return state.revision; }

export function isLoaded() {
  return state.loaded;
}

/* ── 事线 ───────────────────────────────────────────────── */

export function listThreads({ includeDone = false } = {}) {
  const rows = state.threads
    .filter((t) => !t.parent_id) // 分支不占首页位置，它在父线里展开
    .map((t) => decorateThread(t))
    .filter((t) => includeDone || t.status !== 'done');

  return rows.sort((a, b) => {
    const ra = urgencyRank(a);
    const rb = urgencyRank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 4) return (b.last_activity_at || '').localeCompare(a.last_activity_at || '') || a.id - b.id;
    return (a.due_date || '9999').localeCompare(b.due_date || '9999');
  });
}

function urgencyRank(t) {
  const today = todayYmd();
  if (t.due_date && t.due_date < today) return 0;      // 逾期
  if (t.due_date === today) return 1;                   // 今天
  if (t.due_date && t.due_date <= addDays(today, 3)) return 2; // 三天内
  if (t.due_date) return 3;
  return 4;
}

/**
 * 给事线补上 UI 需要的派生字段。
 * 父线的这些数字都含分支 —— 首页那一行说的是「整件事」的进展，不是父线自己那半截。
 */
export function decorateThread(t, depth = 0) {
  if (threadCache.has(t.id)) return threadCache.get(t.id);
  const children = depth > 2 ? [] : childrenOf(t.id).map((k) => decorateThread(k, depth + 1));

  const ids = collectEntryIds(t.id);
  const entries = [...ids].map((id) => index().entries.get(id)).filter(Boolean);
  const last = entries.sort(byOccurredDesc)[0] || null;

  const ownTodos = index().todos.get(t.id) || [];
  const childOpen = children.reduce((n, k) => n + k.open_todos, 0);
  const childDone = children.reduce((n, k) => n + k.done_todos, 0);

  const decorated = {
    ...t,
    own_status: t.status,
    status: effectiveStatus(t),
    children,
    last_entry: last,
    last_activity_at: last?.occurred_at || t.created_at,
    waiting_since: t.waiting_since || t.updated_at || t.last_activity_at || t.created_at,
    entry_count: entries.length,
    open_todos: ownTodos.filter((x) => !x.done).length + childOpen,
    done_todos: ownTodos.filter((x) => x.done).length + childDone,
  };
  threadCache.set(t.id, decorated);
  return decorated;
}

export function getThread(id) {
  const t = index().threads.get(Number(id));
  return t ? decorateThread(t) : null;
}

/**
 * 所有事线标题（小写、去首尾空格）。
 * 批量新建前拿来查重 —— 一口气粘十条进来，里面混着已经建过的很常见。
 */
export function knownTitles() {
  return new Set(state.threads.map((t) => String(t.title || '').trim().toLowerCase()));
}

export async function createThread(options) {
  const id = await mutate((data) => {
    const thread = makeThread(data, options);
    for (const title of options.todos || []) makeTodo(data, thread.id, title);
    return thread.id;
  }, options.expectedRevision);
  return getThread(id);
}
function makeThread(data, { title, status = 'active', due_date = null, counterpart = '', parent_id = null, created_at = nowIso() }) {
  if (!STATUS[status]) throw new Error('状态不正确');
  const id = nextId(data, 'threads');
  const pid = parent_id ? Number(parent_id) : null;
  checkParent(data, id, pid);
  const row = normalizeThread({
    id, title: titleText(title), status, due_date: validDate(due_date),
    counterpart: String(counterpart).trim(), parent_id: pid,
    created_at, updated_at: created_at, last_activity_at: created_at,
    waiting_since: status === 'waiting' ? created_at : null,
  });
  data.threads = [...data.threads, row];
  return row;
}

/** 同批创建共用时间，按输入顺序排列；校验和写入一次完成。 */
export function createThreads(titles) {
  return mutate((data) => {
    const known = new Set(data.threads.map((t) => t.title.trim().toLowerCase()));
    const created = [];
    let duplicates = 0;
    const time = nowIso();
    for (const text of titles) {
      const title = titleText(text);
      const key = title.toLowerCase();
      if (known.has(key)) { duplicates += 1; continue; }
      known.add(key);
      created.push(makeThread(data, { title, created_at: time }));
    }
    return { created, duplicates };
  });
}

export async function mergeThreads({ title, threadIds, expectedRevision }) {
  const groupId = await mutate((data) => {
    const ids = new Set(threadIds.map(Number));
    if (ids.size < 2) throw new Error('请至少选两件事项');
    const parents = new Set(data.threads.map((row) => row.parent_id));
    for (const id of ids) {
      const thread = requireRow(data, 'threads', id);
      if (thread.parent_id) throw new Error(`「${thread.title}」已是子事线，请重新选择`);
      if (parents.has(id)) throw new Error(`「${thread.title}」已有子事线，请重新选择`);
    }
    const group = makeThread(data, { title });
    data.threads = data.threads.map((row) => ids.has(row.id) ? { ...threadPatch(row, {}), parent_id: group.id } : row);
    return group.id;
  }, expectedRevision);
  return getThread(groupId);
}

export async function setParent(threadId, parentId, { expectedRevision } = {}) {
  await mutate((data) => {
    const row = requireRow(data, 'threads', threadId);
    const pid = parentId ? Number(parentId) : null;
    checkParent(data, row.id, pid);
    replaceRow(data, 'threads', { ...row, parent_id: pid, updated_at: nextVersion(row) });
  }, expectedRevision);
  return getThread(threadId);
}

function threadPatch(row, patch) {
  const next = { ...row, updated_at: nextVersion(row) };
  if (row.status === 'waiting' && !row.waiting_since) next.waiting_since = row.updated_at || row.last_activity_at || row.created_at;
  if ('title' in patch) next.title = titleText(patch.title);
  if ('counterpart' in patch) next.counterpart = String(patch.counterpart || '').trim();
  if ('due_date' in patch) next.due_date = validDate(patch.due_date);
  if ('status' in patch) {
    if (!STATUS[patch.status]) throw new Error('状态不正确');
    next.status = patch.status;
    if (patch.status !== row.status) {
      next.waiting_since = patch.status === 'waiting' ? nowIso() : null;
      next.closed_at = patch.status === 'done' ? nowIso() : null;
    }
  }
  return next;
}
export async function updateThread(id, patch, { expectedRevision } = {}) {
  await mutate((data) => {
    const row = requireRow(data, 'threads', id);
    if ('status' in patch && data.threads.some((thread) => thread.parent_id === row.id)) {
      throw new Error('主事项状态由子事线汇总，请切换子事线的状态。');
    }
    return replaceRow(data, 'threads', threadPatch(row, patch));
  }, expectedRevision);
  return getThread(id);
}
export function completeThread(id, options) {
  return completeThreads([id], options);
}

/** 一批只提交一次。撤销清单只包含本次真正改过的事项和分支。 */
export function completeThreads(threadIds, { expectedRevision } = {}) {
  const selected = new Set(threadIds.map(Number));
  return mutate((data) => {
    if (!selected.size) throw new Error('请先选事项');
    const existing = new Set(data.threads.map(row => row.id));
    for (const id of selected) {
      if (!existing.has(id)) throw new Error('有事项已被移除，请重新选择');
    }
    const changes = [];
    data.threads = data.threads.map((row) => {
      if (row.status === 'done' || (!selected.has(row.id) && !selected.has(row.parent_id))) return row;
      const next = threadPatch(row, { status: 'done' });
      const since = row.waiting_since || (row.status === 'waiting' ? row.updated_at || row.last_activity_at || row.created_at : null);
      changes.push({ id: row.id, updatedAt: next.updated_at, status: row.status,
        waitingSince: since, closedAt: row.closed_at || null });
      return next;
    });
    return changes;
  }, expectedRevision);
}
export function undoCompleteThread(changes) {
  return mutate((data) => {
    const originals = new Map(changes.map(change => [change.id, change]));
    data.threads = data.threads.map(row => {
      const change = originals.get(row.id);
      if (!change) return row;
      if (row.status !== 'done' || row.updated_at !== change.updatedAt) throw new Error('事项后来有过修改，未撤销完结');
      originals.delete(row.id);
      return {
        ...row, status: change.status, waiting_since: change.waitingSince,
        closed_at: change.closedAt, updated_at: nextVersion(row),
      };
    });
    if (originals.size) throw new Error('有事项已被移除，未撤销完结');
  });
}
function threadDeletion(data, threadIds) {
  const selected = new Set(threadIds.map(Number));
  if (!selected.size) throw new Error('请先选事项');
  const targets = [...selected].map((id) => requireRow(data, 'threads', id));
  const ids = new Set([...selected, ...data.threads.filter((t) => selected.has(t.parent_id)).map((t) => t.id)]);
  const orphaned = new Set(data.links.filter((l) => ids.has(l.thread_id)).map((l) => l.entry_id));
  for (const link of data.links) if (!ids.has(link.thread_id)) orphaned.delete(link.entry_id);
  return {
    targets, ids, orphaned,
    todos: new Set(data.todos.filter((todo) => ids.has(todo.thread_id)).map((todo) => todo.id)),
    files: new Set(data.attachments.filter((a) => ids.has(a.thread_id) && a.entry_id == null).map((a) => a.id)),
  };
}
export function threadDeletionImpact(threadIds) { return threadDeletion(state, threadIds); }
export function deleteThread(id) { return deleteThreads([id]); }
export function deleteThreads(threadIds, reviewed = null, { expectedRevision } = {}) {
  return mutate((data) => {
    const { targets, ids, orphaned, todos, files } = threadDeletion(data, threadIds);
    const sameSet = (a, b) => a.size === b.size && [...a].every((value) => b.has(value));
    const sameTargets = () => targets.length === reviewed.targets.length && targets.every((t, i) => {
      const before = reviewed.targets[i];
      return t.id === before.id && t.title === before.title && t.parent_id === before.parent_id;
    });
    if (reviewed && (!sameTargets()
      || !sameSet(ids, reviewed.ids) || !sameSet(orphaned, reviewed.orphaned)
      || !sameSet(todos, reviewed.todos) || !sameSet(files, reviewed.files))) {
      throw new Error('删除范围有变化，请取消后重新打开确认。');
    }
    data.threads = data.threads.filter((t) => !ids.has(t.id));
    data.links = data.links.filter((l) => !ids.has(l.thread_id));
    data.todos = data.todos.filter((t) => !ids.has(t.thread_id));
    releaseScheduleLinks(data, todos, ids);
    data.entries = data.entries.map((e) => orphaned.has(e.id) ? { ...e, is_inbox: true } : e);
    data.attachments = data.attachments.filter((a) => !ids.has(a.thread_id) || a.entry_id != null)
      .map((a) => ids.has(a.thread_id) ? { ...a, thread_id: null } : a);
    return { inbox: orphaned.size };
  }, expectedRevision);
}

/* ── 进展记录 ───────────────────────────────────────────── */

export function recordEntry({ content, threadIds = [], occurredAt = null, source = 'text', allowEmpty = false, attachments = [], expectedRevision }) {
  return mutate((data) => {
    const text = String(content || '').trim();
    if (!text && !attachments.length && !allowEmpty) throw new Error('内容不能为空');
    const ts = nowIso();
    const entry = {
      id: nextId(data, 'entries'), content: text, occurred_at: validTime(occurredAt || ts),
      is_inbox: threadIds.length === 0, source: attachments.length ? 'mixed' : source,
      created_at: ts, updated_at: ts,
    };
    data.entries = [...data.entries, entry];
    addLinks(data, entry.id, threadIds);
    for (const item of attachments) makeAttachment(data, { ...item, entryId: entry.id });
    // 收到新的进展后重新计时；补记旧事不会把等待时间抹掉。
    for (const id of threadIds.map(Number)) {
      const t = requireRow(data, 'threads', id);
      const since = t.waiting_since || t.updated_at || t.created_at;
      if (t.status === 'waiting' && entry.occurred_at > since) {
        replaceRow(data, 'threads', { ...t, waiting_since: entry.occurred_at });
      }
    }
    return entry;
  }, expectedRevision);
}

/**
 * 某条线上的进展，默认只含它自己记的。
 * 传 includeChildren 时把分支的记录一起拉进来 —— 父线要能一眼看完所有来龙去脉。
 */
export function entriesOfThread(threadId, { includeChildren = false } = {}) {
  const ids = includeChildren
    ? collectEntryIds(Number(threadId))
    : new Set(entryIdsOfThread(Number(threadId)));

  return [...ids].map((id) => index().entries.get(id)).filter(Boolean)
    .sort(byOccurredDesc)
    .map(decorateEntry);
}

export function decorateEntry(e) {
  const threadIds = threadIdsOfEntry(e.id);
  return {
    ...e,
    thread_ids: threadIds,
    threads: threadIds
      .map((id) => index().threads.get(id))
      .filter(Boolean)
      .map((t) => ({ id: t.id, title: t.title })),
    attachments: index().attachments.get(e.id) || [],
  };
}

export function entryPreview(entry) {
  if (entry.content?.trim()) return entry.content.trim();
  const files = entry.attachments || index().attachments.get(entry.id) || [];
  return files.length ? files.map((file) => file.file_name).join('、') : '空记录';
}

export function inboxEntries() {
  return state.entries
    .filter((e) => threadIdsOfEntry(e.id).length === 0)
    .sort(byOccurredDesc)
    .map(decorateEntry);
}

export function inboxCount() {
  return state.entries.filter((e) => threadIdsOfEntry(e.id).length === 0).length;
}

export function attachEntry(entryId, threadIds) { return attachEntries([entryId], threadIds); }
export function attachEntries(entryIds, threadIds, { expectedRevision } = {}) {
  return mutate((data) => {
    if (!threadIds.length) throw new Error('先选一条事线');
    for (const id of entryIds) {
      const entry = requireRow(data, 'entries', id);
      addLinks(data, entry.id, threadIds);
      replaceRow(data, 'entries', { ...entry, is_inbox: false, updated_at: nowIso() });
    }
  }, expectedRevision);
}
export function updateEntry(entryId, patch, { expectedRevision } = {}) {
  return mutate((data) => {
    const e = requireRow(data, 'entries', entryId);
    const next = { ...e, edited: true, updated_at: nowIso() };
    if ('content' in patch) next.content = String(patch.content).trim();
    if ('occurred_at' in patch) next.occurred_at = validTime(patch.occurred_at);
    if (patch.removeAttachmentIds?.length) {
      const removed = new Set(patch.removeAttachmentIds);
      data.attachments = data.attachments.filter((a) => a.entry_id !== e.id || !removed.has(a.id));
    }
    if (!next.content && !data.attachments.some((a) => a.entry_id === e.id)) throw new Error('请留一点正文或一个附件。');
    replaceRow(data, 'entries', next);
    recalcActivity(data, data.links.filter((l) => l.entry_id === e.id).map((l) => l.thread_id));
    return next;
  }, expectedRevision);
}
function removeEntries(data, ids) {
  const affected = data.links.filter((l) => ids.has(l.entry_id)).map((l) => l.thread_id);
  const before = data.entries.length;
  data.links = data.links.filter((l) => !ids.has(l.entry_id));
  data.attachments = data.attachments.filter((a) => !ids.has(a.entry_id));
  data.entries = data.entries.filter((e) => !ids.has(e.id));
  recalcActivity(data, affected);
  return before - data.entries.length;
}
export function deleteEntry(entryId, { expectedRevision } = {}) {
  return mutate((data) => { removeEntries(data, new Set([Number(entryId)])); }, expectedRevision);
}
export function deleteInboxEntries(entryIds) {
  return mutate((data) => {
    const ids = new Set(entryIds.map(Number));
    // 另一个标签页可能已归类这条记录，只删除仍在收件箱里的记录。
    for (const link of data.links) ids.delete(link.entry_id);
    return { deleted: removeEntries(data, ids) };
  });
}
export function detachEntry(entryId, threadId, { expectedRevision } = {}) {
  return mutate((data) => {
    const e = requireRow(data, 'entries', entryId);
    const tid = Number(threadId);
    data.links = data.links.filter((l) => !(l.entry_id === e.id && l.thread_id === tid));
    const inbox = !data.links.some((l) => l.entry_id === e.id);
    replaceRow(data, 'entries', { ...e, is_inbox: inbox });
    recalcActivity(data, [tid]);
    return { inbox };
  }, expectedRevision);
}

/* ── 待办 ───────────────────────────────────────────────── */

function compareTodos(a, b) {
  if (a.done !== b.done) return a.done ? 1 : -1;
  return (a.due_date || '9999').localeCompare(b.due_date || '9999')
    || (a.created_at || '').localeCompare(b.created_at || '') || a.id - b.id;
}

export function todosOfThread(threadId) {
  const id = threadId === null ? null : Number(threadId);
  return [...(index().todos.get(id) || [])].sort(compareTodos);
}

export function getTodo(id) { return index().todoById.get(Number(id)) || null; }

/** 完结事项里没勾掉的待办留在原处，仍可通过搜索找回。 */
export function listTodos({ includeArchived = false, keyword = '' } = {}) {
  const query = keyword.trim().toLowerCase();
  const sorted = index().sortedTodos ??= [...state.todos].sort(compareTodos);
  return sorted.filter(todo => (!query || todo.title.toLowerCase().includes(query))
    && (includeArchived || todo.done || getThread(todo.thread_id)?.status !== 'done'));
}

function makeTodo(data, threadId, title, dueDate = null) {
  const owner = threadId === null ? null : requireRow(data, 'threads', threadId).id;
  const row = { id: nextId(data, 'todos'), thread_id: owner, title: titleText(title),
    done: false, done_at: null, due_date: validDate(dueDate), sort_order: 0, created_at: nowIso() };
  data.todos = [...data.todos, row];
  return row;
}

export function addTodo(threadId, title, dueDate = null, { expectedRevision } = {}) {
  return mutate(data => makeTodo(data, threadId, title, dueDate), expectedRevision);
}

// 在清单、安排表或对话中修改同一项待办时，一并更新已关联的安排，备份与页面一致。
function storeTodo(data, previous, next) {
  const moved = previous.thread_id !== next.thread_id;
  data.schedules = data.schedules.map(schedule => {
    const owner = item => moved && (!item.thread_id || item.thread_id === previous.thread_id)
      ? next.thread_id : item.thread_id;
    const changed = item => item.todo_id === next.id && (item.done !== next.done || item.thread_id !== owner(item));
    if (!schedule.items.some(changed)) return schedule;
    return { ...schedule, updated_at: nextVersion(schedule), items: schedule.items.map(item => changed(item)
      ? { ...item, thread_id: owner(item), done: next.done } : item) };
  });
  return replaceRow(data, 'todos', next);
}

export function updateTodo(id, patch, { expectedRevision, previous } = {}) {
  return mutate((data) => {
    const row = requireRow(data, 'todos', id);
    if (previous && Object.keys(patch).some(key => row[key] !== previous[key] && row[key] !== patch[key])) {
      throw new Error('这项待办刚有更新，请重新打开后修改。');
    }
    const next = { ...row };
    if ('title' in patch) next.title = titleText(patch.title);
    if ('due_date' in patch) next.due_date = validDate(patch.due_date);
    if ('thread_id' in patch && row.thread_id !== patch.thread_id) {
      next.thread_id = patch.thread_id === null ? null : requireRow(data, 'threads', patch.thread_id).id;
    }
    if ('done' in patch) {
      next.done = !!patch.done;
      next.done_at = next.done ? (row.done_at || nowIso()) : null;
    }
    return storeTodo(data, row, next);
  }, expectedRevision);
}
// 改期和撤销都核对选中的旧值。另一台设备改了其中一项时，整批保持原样。
export function changeDueDates(changes) {
  return mutate(data => {
    const pending = new Map(changes.map(change => [change.id, change]));
    const conflict = '选中的待办已有变化，请重新查看后再改期。';
    if (!pending.size || pending.size !== changes.length) throw new Error(conflict);
    const undo = [];
    data.todos = data.todos.map(todo => {
      const change = pending.get(todo.id);
      if (!change) return todo;
      if (todo.done || todo.title !== change.title || todo.due_date !== change.from) throw new Error(conflict);
      const date = validDate(change.to);
      undo.push({ id: todo.id, title: todo.title, from: date, to: todo.due_date });
      pending.delete(todo.id);
      return { ...todo, due_date: date };
    });
    if (pending.size) throw new Error(conflict);
    return undo;
  });
}

export function deleteTodo(id, { expectedRevision } = {}) {
  return mutate((data) => {
    data.todos = data.todos.filter((t) => t.id !== Number(id));
    releaseScheduleLinks(data, new Set([Number(id)]));
  }, expectedRevision);
}

// 删除待办或事项时保留安排文字、时段和勾选，解除已失效的链接。
function releaseScheduleLinks(data, todoIds, threadIds = new Set()) {
  data.schedules = data.schedules.map(schedule => {
    const affected = item => todoIds.has(item.todo_id) || threadIds.has(item.thread_id);
    if (!schedule.items.some(affected)) return schedule;
    return { ...schedule, updated_at: nextVersion(schedule), items: schedule.items.map(item => !affected(item) ? item : {
      ...item,
      todo_id: todoIds.has(item.todo_id) ? null : item.todo_id,
      thread_id: threadIds.has(item.thread_id) ? null : item.thread_id,
    }) };
  });
}

/** 所有未完成、今天或更早到期的待办 */
export function dueTodos(limit = 6) {
  const today = todayYmd();
  return listTodos().filter(t => !t.done && t.due_date && t.due_date <= today)
    .slice(0, limit).map(t => ({ ...t, thread: index().threads.get(t.thread_id) }));
}

/* ── 「现在该处理」汇总 ────────────────────────────────── */

export function attentionItems(limit = 8) {
  const today = todayYmd();
  const picked = new Map();
  // 需要派生值（状态汇总、含分支的最后活动时间），所以先装饰一遍
  const all = state.threads.map((t) => decorateThread(t));

  // 同一件事只占一行，取最紧急的那个理由，避免一件事刷屏
  const put = (item) => {
    const key = item.thread ? `t${item.thread.id}` : `todo${item.todo?.id}`;
    const prev = picked.get(key);
    if (!prev || item.weight < prev.weight) picked.set(key, item);
  };

  for (const t of all) {
    if (t.status === 'done') continue;
    if (t.due_date && t.due_date < today) {
      put({ kind: 'thread', reason: '事项已逾期', tone: 'danger', thread: t, weight: 0, sort: t.due_date });
    } else if (t.due_date === today) {
      put({ kind: 'thread', reason: '今天到期', tone: 'warn', thread: t, weight: 1, sort: t.due_date });
    }
    // 三天内的不往这里放：列表里日期已经标了颜色，再列一遍就成了重复信息
  }

  // 等对方回话超过三天的，提醒去催。
  // 有分支的父线不参与 —— 它的「在等」是从分支继承来的，分支自己会提醒，不然一件事刷两行
  const threeDaysAgo = new Date(Date.now() - 3 * 864e5).toISOString();
  for (const t of all) {
    if (t.own_status !== 'waiting' || t.children.length) continue;
    if (t.waiting_since && t.waiting_since < threeDaysAgo) {
      put({ kind: 'thread', reason: '该催一下', tone: 'warn', thread: t, weight: 3, sort: t.waiting_since });
    }
  }

  for (const td of dueTodos(Infinity)) {
    const overdue = td.due_date < today;
    put({ kind: 'todo', reason: overdue ? '待办逾期' : '今天该做', tone: overdue ? 'danger' : 'warn',
      todo: td, thread: td.thread, weight: overdue ? 0.5 : 1.5, sort: td.due_date });
  }

  return [...picked.values()]
    .sort((a, b) => a.weight - b.weight || String(a.sort).localeCompare(String(b.sort)))
    .slice(0, limit);
}

/* ── 搜索 ───────────────────────────────────────────────── */

/** 搜已保存的安排。先列今天和接下来的日期，再按由近到远的顺序回查。 */
export function searchSchedules(keyword, limit = 100) {
  const query = keyword.trim().toLowerCase();
  if (!query) return [];
  const today = todayYmd();
  const upcoming = [], past = [];
  for (const schedule of listSchedules()) {
    (schedule.date >= today ? upcoming : past).push(schedule);
  }
  const results = [];
  for (const { id, date, title, items } of upcoming.reverse().concat(past)) {
    const before = results.length;
    for (const [index, item] of items.entries()) {
      if (!item.text.toLowerCase().includes(query)) continue;
      results.push({ id, date, title: item.text, time: item.time, index });
      if (results.length >= limit) return results;
    }
    if (before === results.length && (date.includes(query) || title.toLowerCase().includes(query))) {
      results.push({ id, date, title, time: '', index: -1 });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function searchThreads(keyword, limit = 8, { includeDone = false } = {}) {
  const q = keyword.trim().toLowerCase();
  if (!q) {
    return listThreads().slice(0, limit);
  }
  const scored = state.threads
    .filter((t) => includeDone || effectiveStatus(t) !== 'done')
    .map((t) => {
      const title = t.title.toLowerCase();
      let score = -1;
      if (title.startsWith(q)) score = 0;
      else if (title.includes(q)) score = 1;
      else if ((t.counterpart || '').toLowerCase().includes(q)) score = 2;
      return { t, score };
    })
    .filter((x) => x.score >= 0)
    .sort((a, b) => a.score - b.score || (b.t.last_activity_at || '').localeCompare(a.t.last_activity_at || ''));
  return scored.slice(0, limit).map((x) => decorateThread(x.t));
}

export function searchEntries(keyword, limit = 40) {
  const q = keyword.trim().toLowerCase();
  if (!q) return [];
  return state.entries
    .filter((e) => e.content.toLowerCase().includes(q) || (index().attachments.get(e.id) || []).some((a) => a.file_name.toLowerCase().includes(q)))
    .sort(byOccurredDesc)
    .slice(0, limit)
    .map(decorateEntry);
}

/* ── 附件 ───────────────────────────────────────────────── */

function makeAttachment(data, { entryId = null, threadId = null, blob, name = '', mime = '' }) {
  if (!(blob instanceof Blob)) throw new Error('附件尚未处理好，请稍候');
  if (entryId !== null) requireRow(data, 'entries', entryId);
  if (threadId !== null) requireRow(data, 'threads', threadId);
  const row = { id: nextId(data, 'attachments'), entry_id: entryId === null ? null : Number(entryId),
    thread_id: threadId === null ? null : Number(threadId), file_name: name || blob.name || '未命名文件',
    mime_type: mime || blob.type || 'application/octet-stream', size_bytes: blob.size, blob, created_at: nowIso() };
  data.attachments = [...data.attachments, row];
  return row;
}
export function addAttachment(options) { return mutate((data) => makeAttachment(data, options)); }
export function deleteAttachment(id, { expectedRevision } = {}) {
  return mutate((data) => { data.attachments = data.attachments.filter((a) => a.id !== Number(id)); }, expectedRevision);
}

export function attachmentsOfThread(threadId) {
  return state.attachments
    .filter((a) => a.thread_id === Number(threadId))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/* ── 已确认的安排 ───────────────────────────────────────── */

export function listSchedules() {
  return [...state.schedules].sort((a, b) => b.date.localeCompare(a.date));
}

export function scheduleOn(date) { return state.schedules.find((row) => row.date === date) || null; }

export function saveSchedule(draft, { expectedRevision, expectedScheduleVersion, manual = false } = {}) {
  return mutate(data => writeSchedule(data, draft, expectedScheduleVersion, manual), expectedRevision);
}

// 跨天挪动时一起保存两天，任一天已更新就撤回整个修改。
export function saveEditedSchedules(changes) {
  return mutate(data => changes.map(({ draft, version }) => writeSchedule(data, draft, version, true)));
}

function writeSchedule(data, { date, title, items, overlap_reason, overlap_approval }, expectedScheduleVersion, manual) {
  const previous = data.schedules.find((row) => row.date === date);
  if (expectedScheduleVersion !== undefined && (previous?.updated_at || null) !== expectedScheduleVersion) {
    throw new Error('这天的安排刚有更新，请重新查看后再确认。');
  }
  const time = nextVersion(previous);
  const schedule = {
    id: previous?.id || nextId(data, 'schedules'), date, title: title.trim(),
    created_at: previous?.created_at || time, updated_at: time,
    items: items.map((item) => {
      const todo = item.todo_id ? data.todos.find((row) => row.id === item.todo_id) : null;
      const old = previous?.items.find((row) => item.todo_id ? row.todo_id === item.todo_id : row.text === item.text);
      const owner = item.thread_id ?? todo?.thread_id;
      const thread = data.threads.find((row) => row.id === owner);
      if (item.todo_id && !todo && old?.todo_id !== item.todo_id) throw new Error('关联的待办已不存在，请重新安排。');
      if (owner && !thread && old?.thread_id !== owner) throw new Error('关联的事项已不存在，请重新安排。');
      return { time: item.time.trim(), text: item.text.trim(), thread_id: thread?.id || null,
        todo_id: todo?.id || null, done: todo ? todo.done : manual ? !!item.done : old?.done || false,
        ...(item.focus ? { focus: { ...item.focus } } : {}) };
    }),
  };
  if (overlap_reason?.trim() && overlap_approval) {
    schedule.overlap_reason = overlap_reason.trim();
    schedule.overlap_approval = overlap_approval;
  }
  validateSchedule(schedule);
  if (previous) replaceRow(data, 'schedules', schedule);
  else data.schedules = [...data.schedules, schedule];
  return schedule;
}

export function setScheduleItemDone(id, index, done, { expectedUpdatedAt } = {}) {
  return mutate((data) => {
    const schedule = requireRow(data, 'schedules', id);
    if (expectedUpdatedAt && schedule.updated_at !== expectedUpdatedAt) throw new Error('安排刚有调整，请核对后重新勾选。');
    if (!Number.isSafeInteger(index) || !schedule.items[index]) throw new Error('这项安排已不存在，请刷新后再试。');
    const item = schedule.items[index];
    const todo = data.todos.find((row) => row.id === item.todo_id);
    if (todo) {
      storeTodo(data, todo, { ...todo, done, done_at: done ? todo.done_at || nowIso() : null });
      return;
    }
    replaceRow(data, 'schedules', { ...schedule, updated_at: nextVersion(schedule),
      items: schedule.items.map((row, i) => i === index ? { ...row, done } : row) });
  });
}

export function deleteSchedule(id, { expectedRevision } = {}) {
  return mutate((data) => { data.schedules = data.schedules.filter((row) => row.id !== id); }, expectedRevision);
}

/* ── 导入导出 ───────────────────────────────────────────── */

export function dump({ includeBlobs = false } = {}) {
  return {
    app: 'shixian',
    version: 1,
    exported_at: nowIso(),
    threads: state.threads,
    entries: state.entries,
    links: state.links,
    todos: state.todos,
    schedules: state.schedules,
    attachments: includeBlobs ? state.attachments : state.attachments.map(({ blob, ...rest }) => rest),
  };
}

export async function restore(payload, { expectedRevision } = {}) {
  const { prepareBackup } = await import('./backup.js');
  const prepared = await prepareBackup(payload);
  await mutate((data, revision) => {
    if (sharedMode && expectedRevision !== revision) {
      throw new Error('另一台设备刚更新了记录，请刷新后再确认。');
    }
    for (const table of idb.TABLES) data[table] = prepared[table];
  });
}

export async function stats() {
  return {
    threads: state.threads.length,
    active: listThreads().length,
    entries: state.entries.length,
    inbox: inboxCount(),
    todos: state.todos.filter((t) => !t.done).length,
    attachments: state.attachments.length,
    attachmentBytes: state.attachments.reduce((n, a) => n + (a.blob?.size || 0), 0),
    missingAttachments: state.attachments.filter((a) => !a.blob).length,
  };
}

export { STATUS, todayYmd, addDays };
