import test from 'node:test';
import assert from 'node:assert/strict';

let instance = 0;
const reload = () => import(new URL(`../src/drafts.js?reload=${++instance}`, import.meta.url));

test('基本信息草稿在刷新后恢复，保存后清除，并与重建的记录隔离', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const stored = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  } });
  try {
    const first = await reload();
    const key = '1:2026-12-08T00:00:00Z';
    const draft = { title: '未保存的样例名称', due_date: '', counterpart: '样例相关人' };
    first.saveInfoDraft(key, draft);
    assert.deepEqual((await reload()).getInfoDraft(key), draft);
    assert.deepEqual((await reload()).getInfoDraft('1:2026-12-08T00:01:00Z'), {});
    first.saveInfoDraft(key, {});
    assert.equal(stored.size, 0);
    assert.deepEqual((await reload()).getInfoDraft(key), {});
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  }
});

test('损坏的会话草稿不阻止编辑，草稿只恢复允许的文字字段', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  let value = '{broken';
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => value } });
  try {
    assert.deepEqual((await reload()).getInfoDraft('broken'), {});
    value = JSON.stringify({ title: '样例名称', due_date: 123, unexpected: '忽略' });
    assert.deepEqual((await reload()).getInfoDraft('fields'), { title: '样例名称' });
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  }
});

test('会话存储不可用时，当前页仍保留未保存输入', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem() { throw new Error('storage unavailable'); },
    setItem() { throw new Error('storage unavailable'); },
    removeItem() { throw new Error('storage unavailable'); },
  } });
  try {
    const drafts = await reload();
    drafts.saveInfoDraft('memory', { title: '仍在编辑的样例' });
    assert.deepEqual(drafts.getInfoDraft('memory'), { title: '仍在编辑的样例' });
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  }
});
