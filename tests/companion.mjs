import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idleScene, homeFace, assistantFace, assistantReaction } from '../src/components/companion.js';

test('助手按成功的操作选表情，改名、重新打开、删除和拟草案不庆祝', () => {
  assert.equal(assistantReaction('complete_thread'), 'cheer');
  assert.equal(assistantReaction('update_thread', { status: 'done' }), 'cheer');
  assert.equal(assistantReaction('update_todo', { done: true }), 'cheer');
  assert.equal(assistantReaction('update_todo', { done: false }), null);
  assert.equal(assistantReaction('update_thread', { title: '完成活动' }), null);
  for (const [action, face] of Object.entries({ create_thread: 'wave', record_entry: 'wink', add_todo: 'ok', attach_entries: 'hit' })) {
    assert.equal(assistantReaction(action), face);
  }
  for (const action of ['get_records', 'delete_threads', 'propose_schedule']) assert.equal(assistantReaction(action), null);
});

test('空闲时段随本地作息变化，每个边界都指向未来', () => {
  for (let hour = 0; hour < 24; hour++) {
    const [next, face] = idleScene(hour);
    assert.ok(next > hour && next <= 24);
    assert.equal(idleScene(next - 1)[1], face);
  }
  for (const [hour, expected] of [[0, 'wish'], [6, 'wave'], [7, 'bread'], [10, 'hello'], [11, 'hungry'],
    [12, 'meal'], [14, 'tea'], [16, 'skate'], [17, 'hungry'], [18, 'meal'], [20, 'wink'], [22, 'wish']]) {
    assert.equal(idleScene(hour)[1], expected);
  }
});

test('首页当前操作优先于提醒，退出多选和筛选后恢复', () => {
  assert.equal(homeFace({ selecting: true, filter: 'waiting', urgent: 2 }), 'challenge');
  for (const [filter, expected] of Object.entries({ waiting: 'please', active: 'ready', done: 'sing', attention: 'announce', all: 'wave' })) {
    assert.equal(homeFace({ filter, urgent: 2 }), expected);
  }
  assert.equal(homeFace({ filter: 'open', pending: 1, urgent: 1 }), 'boxing');
  assert.equal(homeFace({ filter: 'open', pending: 1 }), 'focus');
  assert.equal(homeFace({ filter: 'open', pending: 3 }), null);
});

test('快捷问题的提问、匹配结果与手写草稿互不干扰', () => {
  assert.equal(assistantFace({}), null);
  assert.equal(assistantFace({ drafting: true }), 'hello');
  assert.equal(assistantFace({ question: {} }), 'blush');
  for (const [intent, busy, done] of [['priorities', 'think', 'pick'], ['gap', 'focus', 'hit'],
    ['weekly', 'laptop', 'wow'], ['followups', 'please', 'announce']]) {
    const question = { intent };
    assert.equal(assistantFace({ question, busy: true, drafting: true }), busy);
    assert.equal(assistantFace({ question, matched: true, drafting: true }), done);
  }
  assert.equal(assistantFace({ question: { intent: 'gap' }, matched: false }), 'puzzled');
});

test('草案只在保存成功后庆祝，停止和故障有各自的反馈', () => {
  const question = { intent: 'plan', source: { todos: [1] } };
  assert.equal(assistantFace({ question, busy: true }), 'aim');
  assert.equal(assistantFace({ question: { intent: 'plan' }, busy: true }), 'laptop');
  const draft = { question, result: { proposed: true } };
  assert.equal(assistantFace(draft), 'ok');
  assert.equal(assistantFace({ ...draft, saving: true }), 'focus');
  assert.equal(assistantFace({ question, result: { proposed: true, saved: true } }), 'cheer');
  assert.equal(assistantFace({ ...draft, error: '已停止回复。' }), 'rush');
  assert.equal(assistantFace({ ...draft, error: '连接失败' }), 'tear');
});
