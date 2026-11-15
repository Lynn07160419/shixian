import { prepareBackup, serializeBackup } from './backup.js';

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

export async function readSharedSnapshot(revision) {
  const headers = revision == null ? {} : { 'If-None-Match': '"' + revision + '"' };
  const response = await call('snapshot', { headers });
  if (response.status === 304) return null;
  requireSuccess(response);
  const { revision: current, snapshot } = await response.json();
  return { ...await prepareBackup(snapshot), sequences: snapshot.sequences, revision: current };
}

async function submit(body) {
  const options = { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body };
  let response;
  try {
    response = await call('snapshot', options);
  } catch {
    return call('snapshot', options);
  }
  // A retry uses the same request ID so a lost response can't create a second record.
  if ([502, 503, 504].includes(response.status)) return call('snapshot', options);
  return response;
}

export async function updateSharedSnapshot(change) {
  const requestId = crypto.randomUUID();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { revision, ...data } = await readSharedSnapshot();
    const result = change(data, revision);
    if (result?.then) throw new Error('事务中的修改必须同步完成');
    const snapshot = await serializeBackup({ app: 'shixian', ...data });
    const response = await submit(JSON.stringify({ revision, requestId, snapshot }));
    if (response.status === 409) continue;
    requireSuccess(response);
    const saved = await response.json();
    return { data: { ...data, revision: saved.revision }, result };
  }
  throw new Error('另一台设备正在连续修改，输入已保留，请稍后重试。');
}
