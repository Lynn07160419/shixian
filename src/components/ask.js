import { chat, newChat, setChatDraft } from '../assistant.js';
import { go } from '../router.js';
import { toast } from '../ui.js';

export function scheduleQuestion(todos) {
  const tasks = todos.map(todo => '· ' + todo.title + '（待办编号 ' + todo.id + '）');
  return '请根据今天剩下的空档，给以下待办排时间。保留课表和已有安排，时间不够的列出来。只拟草案。\n' + tasks.join('\n');
}

/** 从其他页面带入的新问题独立成一段对话。旧问题和草稿保留在历史里。 */
export function askAssistant(prompt, { readOnly = true } = {}) {
  if (prompt.length > 12000) return toast('这些待办太多，请先筛选一部分再排时间。');
  if (chat.busy) return toast('助手正在回复，请稍后再试。');
  if (chat.draft !== prompt) newChat();
  setChatDraft(prompt, { readOnly });
  go('/assistant');
}
