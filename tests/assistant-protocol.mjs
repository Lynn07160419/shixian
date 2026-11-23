import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantText, hasProtocol } from '../src/assistant-protocol.js';

test('legacy serialized instructions are hidden without changing the stored conversation', () => {
  const original = '我来调整。\n<tool_calls:6124c78e><arg_value:6124c78e>private</arg_value:6124c78e></tool_calls:6124c78e>';
  assert.equal(hasProtocol(original), true);
  assert.match(assistantText(original), /我来调整/);
  assert.match(assistantText(original), /继续回复/);
  assert.doesNotMatch(assistantText(original), /tool_calls|arg_value|private/);
  assert.match(original, /private/);
});

test('reserved tags do not appear while streaming, even when split between chunks', () => {
  const text = '<tool_calls:6124c78e><tool_call:6124c78e>propose_schedule';
  for (let end = 1; end <= text.length; end++) assert.equal(assistantText(text.slice(0, end), { partial: true }), '');
  assert.equal(assistantText('我来调整。<to', { partial: true }), '我来调整。');
  assert.equal(assistantText('1 < 2，空档大于 30 分钟。', { partial: true }), '1 < 2，空档大于 30 分钟。');
  assert.equal(assistantText('普通任务，没有内部标记。'), '普通任务，没有内部标记。');
});
