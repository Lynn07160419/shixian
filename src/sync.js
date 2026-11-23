import { decodeAttachment, encodeAttachment, prepareBackup } from './backup.js';
import { TABLES } from './db.js';

export const sharedMode = typeof document !== 'undefined'
  && document.querySelector('meta[name="shixian-storage"]')?.content === 'server';

const api = '/api/shixian/';

export class SignInRequired extends Error {
  constructor() {
    super('登录已到期，输入已保留。重新登录后可继续保存。');
  }
}

export function openSignIn() {
  window.location.replace('/login/' + window.location.hash);
}

async function call(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    return await fetch(api + path, {
      ...options,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    throw new Error('暂时连不上服务器，输入已保留，请稍后重试。');
  } finally {
    clearTimeout(timer);
  }
}

function requireSuccess(response) {
  if (response.status === 401) throw new SignInRequired();
  if (response.status === 413) throw new Error('这份数据超过了同步容量，输入已保留。');
  if (!response.ok) throw new Error('同步暂时不可用，输入已保留，请稍后重试。');
}

export async function signIn(username, password) {
  return call('session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

export async function signOut() {
  requireSuccess(await call('session', { method: 'DELETE' }));
  window.location.replace('/login/');
}

export function watchSharedRevisions(onRevision, onUnavailable) {
  let stream = null;
  let retry = null;

  function stop() {
    stream?.close();
    stream = null;
    clearTimeout(retry);
    retry = null;
  }

  function connect() {
    if (stream || retry !== null || document.visibilityState !== 'visible') return;
    const events = new EventSource(api + 'events');
    stream = events;
    events.onmessage = ({ data }) => {
      const revision = Number(data);
      if (data !== '' && Number.isSafeInteger(revision) && revision >= 0) onRevision(revision);
    };
    events.onerror = () => {
      if (stream !== events || events.readyState !== EventSource.CLOSED) return;
      stop();
      onUnavailable();
      retry = setTimeout(() => {
        retry = null;
        connect();
      }, 2500);
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') connect();
    else stop();
  });
  window.addEventListener('pageshow', connect);
  window.addEventListener('pagehide', stop);
  connect();
}

export async function readSharedSnapshot(previous) {
  const since = previous?.revision;
  const resource = since == null ? 'snapshot' : `snapshot?since=${since}`;
  const headers = since == null ? {} : { 'If-None-Match': `"${since}"` };
  const response = await call(resource, { headers });
  if (response.status === 304) return null;
  requireSuccess(response);
  const { revision, snapshot, changes, sequences } = await response.json();
  if (snapshot) return { ...await prepareBackup(snapshot), sequences: snapshot.sequences, revision };
  return applySharedChanges(previous, changes, sequences, revision);
}

const rowKey = (table, row) => table === 'links' ? [row.thread_id, row.entry_id] : row.id;
const keyText = (key) => Array.isArray(key) ? key.join('/') : key;
const byKey = (table, rows) => new Map(rows.map((row) => [keyText(rowKey(table, row)), row]));
const sameRow = (old, row) => old === row || (old && Object.keys(old).length === Object.keys(row).length
  && Object.keys(row).every((key) => Object.hasOwn(old, key) && old[key] === row[key]));

async function sameFile(before, after) {
  if (before === after) return true;
  if (!before || !after || before.size !== after.size) return false;
  const [left, right] = await Promise.all([before.arrayBuffer(), after.arrayBuffer()]);
  const bytes = new Uint8Array(right);
  return new Uint8Array(left).every((byte, index) => byte === bytes[index]);
}

async function diffSharedSnapshot(previous, current) {
  const changes = {};
  for (const table of TABLES) {
    if (previous[table] === current[table]) continue;
    const left = byKey(table, previous[table] || []);
    const put = [];
    for (const row of current[table]) {
      const key = keyText(rowKey(table, row));
      const old = left.get(key);
      left.delete(key);
      if (sameRow(old, row)) continue;
      if (table !== 'attachments') {
        put.push(row);
      } else if (old && await sameFile(old.blob, row.blob)) {
        const { blob, ...metadata } = row;
        const { blob: oldBlob, ...oldMetadata } = old;
        if (!sameRow(oldMetadata, metadata)) put.push(metadata);
      } else {
        put.push(await encodeAttachment(row));
      }
    }
    const remove = [...left.values()].map((row) => rowKey(table, row));
    if (put.length || remove.length) changes[table] = { put, remove };
  }
  return changes;
}

function applySharedChanges(previous, changes, sequences, revision) {
  const current = { ...previous, sequences, revision };
  for (const [table, { put, remove }] of Object.entries(changes)) {
    const rows = byKey(table, previous[table] || []);
    for (const key of remove) rows.delete(keyText(key));
    for (const row of put) {
      const key = keyText(rowKey(table, row));
      rows.set(key, table === 'attachments' ? decodeAttachment(row, { cached: rows.get(key)?.blob }) : row);
    }
    current[table] = [...rows.values()];
  }
  return current;
}

async function submit(body) {
  const options = { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body };
  const send = async () => {
    const response = await call('snapshot', options);
    if (!response.ok) return { response };
    try {
      const { revision } = await response.json();
      if (Number.isSafeInteger(revision)) return { response, revision };
    } catch { /* Retry an incomplete response with the same request ID. */ }
    throw new Error('没收到保存确认，输入已保留。请稍后重试。');
  };
  let saved;
  try {
    saved = await send();
  } catch {
    return send();
  }
  // A retry uses the same request ID so a lost response can't create a second record.
  if ([502, 503, 504].includes(saved.response.status)) return send();
  return saved;
}

export async function updateSharedSnapshot(previous, change) {
  let current = previous.revision == null ? await readSharedSnapshot() : previous;
  const requestId = crypto.randomUUID();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { revision, ...data } = current;
    const result = change(data, revision);
    if (result?.then) throw new Error('事务中的修改必须同步完成');
    const changes = await diffSharedSnapshot(current, data);
    const sequences = Object.fromEntries(Object.entries(data.sequences || {})
      .filter(([table, id]) => current.sequences?.[table] !== id));
    const saved = await submit(JSON.stringify({ revision, requestId, changes, sequences }));
    const { response } = saved;
    if (response.status === 422) {
      const error = await response.json().catch(() => ({}));
      const failure = new Error(error.error || '安排与课表时间冲突，请调整后再保存。');
      failure.code = 'schedule_conflict';
      throw failure;
    }
    if (response.status === 409) {
      current = await readSharedSnapshot(current) || current;
      continue;
    }
    requireSuccess(response);
    return { data: { ...data, revision: saved.revision }, result };
  }
  throw new Error('另一台设备正在连续修改，输入已保留，请稍后重试。');
}
