import { chat, newChat, setChatDraft } from '../assistant.js';
import { go } from '../router.js';
import { toast } from '../ui.js';

export function scheduleQuestion(todos) {
  const tasks = todos.map(todo => '· ' + todo.title);
  return '把这些待办排进今天的空档。\n' + tasks.join('\n');
}

// 只在用户主动点击的这次跳转中使用，不写入网址或浏览器存储，刷新与前进后退不会再次发问。
let launch = null;
export function takeAssistantLaunch() {
  const current = launch;
  launch = null;
  return current;
}

/** 从其他页面带入的新问题独立成一段对话。旧问题和草稿保留在历史里。 */
export function askAssistant(prompt, { readOnly = true, source = null, label, intent } = {}) {
  if (prompt.length > 12000) return toast('这些待办太多，请先筛选一部分再排时间。');
  if (chat.busy) return toast('助手正在回复，请稍后再试。');
  if (chat.messages.length || chat.draft !== prompt) newChat();
  launch = readOnly ? { prompt, options: { source, label, intent } } : null;
  setChatDraft(prompt, { readOnly, source });
  go('/assistant');
}
