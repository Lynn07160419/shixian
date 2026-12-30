import { el, glyph } from '../dom.js';
import { followLink, entryPath, todoPath } from '../router.js';
import * as repo from '../repo.js';
import { sheet, toast } from '../ui.js';
import { scheduleSlotAction, rememberTodo } from './assistant-shortcuts.js';
import { scheduleQuestion } from './ask.js';

const internal = /^\/(?:thread\/\d+(?:\/(?:records|todos))?|inbox|tasks|search|settings|schedules|timetable)?(?:\?[\w%=&:.-]*)?$/;

// 早期对话里，模型有时把随手待办指向收件箱，或只链接到父事项。
// 标题能唯一确定时校正链接。重名时只信匹配的 ID，避免跳到另一件事。
function resolveTarget(label, path) {
  if (!internal.test(path)) return null;
  const [route, search] = path.split('?');
  const query = new URLSearchParams(search);
  const threadId = Number(route.split('/')[2]);
  if (query.has('entry')) {
    const id = Number(query.get('entry'));
    const { entries, links } = repo.dump();
    if (!entries.some(row => row.id === id)) return null;
    const owners = links.filter(row => row.entry_id === id).map(row => row.thread_id);
    return { path: entryPath(id, owners.includes(threadId) ? threadId : owners[0]) };
  }
  if (query.has('todo') || /^\/(inbox|tasks|thread\/\d+(?:\/todos)?)?$/.test(route)) {
    const quoted = label.match(/^(?:随手)?待办\s*[「“](.+)[」”]$/)?.[1];
    const byId = repo.getTodo(query.get('todo'));
    const matches = repo.listTodos({ includeArchived: true }).filter(todo => todo.title === (quoted || label).trim());
    const validId = matches.includes(byId) || (!quoted && !matches.length);
    const todo = matches.length === 1 ? matches[0] : (validId ? byId : null);
    if (todo && (quoted || query.has('todo') || !threadId || repo.getThread(threadId)?.title !== label)) {
      return { path: todoPath(todo), todo: String(todo.id) };
    }
    if (quoted || query.has('todo')) return null;
  }
  if (threadId && !repo.getThread(threadId)) return null;
  return { path };
}

export function recordLink(label, value, key) {
  const target = resolveTarget(label, value);
  if (!target) return el('span', { text: label });
  const { path, todo } = target;
  return el('a', { href: '#' + path, dataset: { navKey: key, ...(todo ? { linkedTodo: todo } : {}) },
    text: label, onClick: event => followLink(event, path) });
}

function inline(node, text, key) {
  const pattern = /\[([^\]\n]+)\]\(#(\/[^\s)]*)\)|\*\*(.+?)\*\*|`([^`]+)`/g;
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    node.append(text.slice(from, match.index));
    if (match[1]) node.append(recordLink(match[1].replaceAll('**', ''), match[2], key + ':' + match.index));
    else if (match[3]) {
      const strong = el('strong');
      inline(strong, match[3], key + ':' + match.index);
      node.append(strong);
    } else node.append(el('code', { text: match[4] }));
    from = match.index + match[0].length;
  }
  node.append(text.slice(from));
}

export function richText(text, key = 'assistant') {
  const node = el('div', { class: 'assistant-message__text' });
  let list = null;
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) { list = null; continue; }
    const bullet = line.match(/^\s*(?:(\d+)[.、)]|[-*•])\s+(.+)$/);
    const heading = line.match(/^#{1,5}\s+(.+)$/);
    const quote = line.match(/^>\s+(.+)$/);
    const row = el(bullet ? 'li' : heading ? 'h3' : quote ? 'blockquote' : 'p');
    const value = quote ? el('span') : row;
    inline(value, bullet?.[2] || heading?.[1] || quote?.[1] || line.trim(), key + ':' + index);
    if (quote) row.append(value, el('button', { text: '复制这句', onClick: () => copyAnswer(value) }));
    if (bullet) {
      const tag = bullet[1] ? 'ol' : 'ul';
      if (list?.localName !== tag) {
        list = el(tag, bullet[1] ? { start: Number(bullet[1]) } : {});
        node.append(list);
      }
      list.append(row);
    } else {
      list = null;
      node.append(row);
    }
  }
  return node;
}

function addFromAnswer(text) {
  const lines = [...text.querySelectorAll('p, li, blockquote > span')].map(row => row.textContent.trim()).filter(Boolean);
  if (lines.length < 2) return rememberTodo(lines[0] || text.textContent);
  const dialog = sheet({ title: '记哪一条？' });
  for (const value of lines) dialog.body.append(el('button', { class: 'chat-choice', onClick: () => {
    dialog.close();
    rememberTodo(value);
  } }, [el('span', { text: value })]));
}

async function copyAnswer(node) {
  try {
    const content = [...node.querySelectorAll('h3, p, li, blockquote > span')].map(row => row.textContent).join('\n');
    await navigator.clipboard.writeText(content || node.textContent);
    toast('已复制');
  } catch {
    window.getSelection()?.selectAllChildren(node);
    toast('已选中，请手动复制');
  }
}

export function answerTools(text, ask, question) {
  if (question?.intent === 'followups' && text.querySelector('blockquote button')) return null;
  const copy = el('button', { title: '复制回复', 'aria-label': '复制回复', onClick: () => copyAnswer(text) }, [glyph('copy')]);
  const ids = new Set([...text.querySelectorAll('[data-linked-todo]')].map(a => a.dataset.linkedTodo));
  const tasks = [...ids].map(id => repo.getTodo(id)).filter(todo => todo && !todo.done && repo.getThread(todo.thread_id)?.status !== 'done');
  const slot = question?.source?.slot;
  const plan = tasks.length > 1 ? '给这几项排时间' : '排时间';
  const action = slot ? tasks.length === 1 ? scheduleSlotAction(slot, tasks[0]) : null
    : tasks.length ? el('button', { class: 'answer-plan', text: plan,
      onClick: () => ask(scheduleQuestion(tasks), { intent: 'plan',
        label: tasks.length === 1 ? `安排「${tasks[0].title}」` : `给这 ${tasks.length} 项排时间`,
        source: { todos: tasks.map(row => row.id) } }) })
    : el('button', { text: '记待办', 'aria-label': '记成待办', onClick: () => addFromAnswer(text) });
  return el('div', { class: 'answer-tools' }, [action, copy]);
}
