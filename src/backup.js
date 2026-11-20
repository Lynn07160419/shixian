/** 可移植备份。v2 带附件原始字节，兼容只含文字的 v1。 */
import { validateSchedule } from './schedule-data.js';

const TABLES = ['threads', 'entries', 'links', 'todos', 'attachments', 'schedules'];
const isId = (id) => Number.isSafeInteger(id) && id > 0;
const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const fail = (message) => { throw new Error(`备份无法恢复：${message}`); };
function checkDate(date) {
  if (date === null || date === undefined || date === '') return;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('日期格式不正确');
  const d = new Date(`${date}T12:00:00`);
  if (!Number.isFinite(d.getTime()) || d.getFullYear() !== Number(date.slice(0, 4)) ||
      d.getMonth() + 1 !== Number(date.slice(5, 7)) || d.getDate() !== Number(date.slice(8))) fail('日期不存在');
}

/** 先检查全部结构和关联，再允许进入覆盖恢复。 */
export function inspectBackup(payload) {
  if (!payload || payload.app !== 'shixian') throw new Error('这不是事线的备份文件');
  if (![1, 2].includes(payload.version ?? 1)) fail('版本不受支持，请更新事线后再试');
  for (const table of TABLES) {
    if (!Array.isArray(payload[table]) && !(['todos', 'attachments', 'schedules'].includes(table) && payload[table] === undefined)) {
      fail(`${table} 数据不完整`);
    }
  }
  const rows = Object.fromEntries(TABLES.map((table) => [table, payload[table] || []]));
  const ids = {};
  for (const table of TABLES.filter((name) => name !== 'links')) {
    ids[table] = new Set();
    for (const row of rows[table]) {
      if (!row || !isId(row.id) || ids[table].has(row.id)) fail(`${table} 有重复或无效的编号`);
      ids[table].add(row.id);
      if (!isTime(row.created_at)) fail('创建时间不正确');
      for (const field of ['updated_at', 'last_activity_at', 'closed_at', 'done_at']) {
        if (row[field] != null && !isTime(row[field])) fail('记录时间不正确');
      }
    }
  }
  const threads = new Map(rows.threads.map((row) => [row.id, row]));
  for (const t of rows.threads) {
    if (typeof t.title !== 'string' || !t.title.trim()) fail('事线没有标题');
    if (!['active', 'waiting', 'done'].includes(t.status)) fail('事线状态不正确');
    checkDate(t.due_date);
    if (t.counterpart != null && typeof t.counterpart !== 'string') fail('相关人格式不正确');
    if (t.waiting_since != null && !isTime(t.waiting_since)) fail('等待时间不正确');
    if (t.parent_id) {
      const parent = threads.get(t.parent_id);
      if (!parent || parent.id === t.id || parent.parent_id) fail('分支关系不正确，最多只能有两层');
    }
  }
  for (const e of rows.entries) {
    if (typeof e.content !== 'string' || !isTime(e.occurred_at)) fail('进展正文或发生时间不正确');
  }
  const links = new Set();
  for (const link of rows.links) {
    if (!link || !ids.threads.has(link.thread_id) || !ids.entries.has(link.entry_id)) fail('记录指向了不存在的事线');
    const key = `${link.thread_id}/${link.entry_id}`;
    if (links.has(key)) fail('存在重复关联');
    links.add(key);
  }
  for (const todo of rows.todos) {
    if (todo.thread_id !== null && !ids.threads.has(todo.thread_id)) fail('待办归属不存在');
    if (typeof todo.title !== 'string' || !todo.title.trim() || typeof todo.done !== 'boolean') fail('待办数据不正确');
    checkDate(todo.due_date);
  }
  for (const a of rows.attachments) {
    if ((a.entry_id != null && !ids.entries.has(a.entry_id)) || (a.thread_id != null && !ids.threads.has(a.thread_id))) fail('附件归属不存在');
    if (typeof a.file_name !== 'string' || typeof a.mime_type !== 'string') fail('附件信息不完整');
    if (payload.version === 2 && !a.missing && typeof a.data_base64 !== 'string') fail('缺少附件文件');
  }
  const dates = new Set();
  for (const schedule of rows.schedules) {
    validateSchedule(schedule);
    if (dates.has(schedule.date)) fail('同一日期有重复的安排表');
    dates.add(schedule.date);
  }
  return {
    threads: rows.threads.length, entries: rows.entries.length, attachments: rows.attachments.length,
    missing: rows.attachments.filter((a) => payload.version !== 2 || a.missing).length,
  };
}

export async function prepareBackup(payload) {
  inspectBackup(payload);
  const data = Object.fromEntries(TABLES.map((table) => [table, (payload[table] || []).map((row) => ({ ...row }))]));
  const linked = new Set(data.links.map((l) => l.entry_id));
  data.entries = data.entries.map((e) => ({ ...e, is_inbox: !linked.has(e.id), occurred_at: new Date(e.occurred_at).toISOString() }));
  data.links = data.links.map(({ thread_id, entry_id }) => ({ thread_id, entry_id }));
  data.attachments = data.attachments.map((row) => decodeAttachment(row, { legacy: payload.version !== 2 }));
  return data;
}

export function decodeAttachment({ data_base64, missing, blob: ignored, ...row }, { legacy = false, cached } = {}) {
  if (legacy || missing) return row;
  if (data_base64 === undefined && cached) {
    if (row.size_bytes !== cached.size) fail('附件文件大小不匹配');
    return { ...row, blob: cached.type === row.mime_type ? cached : cached.slice(0, cached.size, row.mime_type) };
  }
  if (typeof data_base64 !== 'string'
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data_base64)) fail('附件编码已损坏');
  const binary = atob(data_base64);
  if (row.size_bytes !== binary.length) fail('附件文件大小不匹配');
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return { ...row, blob: new Blob([bytes], { type: row.mime_type }) };
}

export async function encodeAttachment({ blob, ...row }) {
  if (!blob) return { ...row, missing: true };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return { ...row, size_bytes: blob.size, data_base64: btoa(chunks.join('')) };
}

export async function serializeBackup(snapshot) {
  const attachments = [];
  for (const row of snapshot.attachments) attachments.push(await encodeAttachment(row));
  return { ...snapshot, version: 2, attachments };
}
