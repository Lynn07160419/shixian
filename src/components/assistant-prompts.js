import { el, glyph } from '../dom.js';
import { sheet, confirmDialog } from '../ui.js';
import { followLink } from '../router.js';
import { dayName, groupTasks, remainingGaps } from '../planning.js';
import { ymd, momentLabel } from '../format.js';
import { timeOfDay } from '../schedule-data.js';
import * as repo from '../repo.js';
import { readTimetable } from '../study.js';
import { forgetChat, recentChats } from '../assistant.js';

function questions() {
  const groups = groupTasks(repo.listTodos());
  const urgent = groups.overdue.length + groups.today.length;
  const waiting = repo.listThreads().flatMap(t => t.children.length ? t.children : [t]).filter(t => t.status === 'waiting');
  return [
    ['calendar', '安排今天', '合并课表和待办', '给我一张今天的全天安排表。保留课表和已有安排，把适合今天做的待办排进剩余时间，给吃饭和休息留时间。'],
    ['tasks', '先做什么', urgent ? `${urgent} 项待办到期或逾期` : '从未完成的待办中挑选', '结合今天的课表和截止日，建议先做哪三件事。每件给一个具体的下一步和原待办链接，不够三件不用凑。只给建议。', 'priorities'],
    ['clock', '跟进回复', waiting.length ? `${waiting.length} 条事线在等回复` : '查找还没收到的回复', '请按已等待的时间列出还在等回复的事，核对最新进展。每件事写一句能直接发给对方的话，单独成行。只起草，保留原记录。', 'followups'],
    ['history', '回顾最近一周', '进展、完成和遗留事项', '按主事项整理最近七天的进展和完成的待办，标出还没解决的问题和下一步。给出原记录链接，只做回顾。', 'weekly'],
  ];
}

function shortcuts(prepare) {
  return el('div', { class: 'assistant-intents' }, questions().map(([mark, title, hint, prompt, intent]) =>
    el('button', { type: 'button', onClick: () => prepare(prompt, intent) }, [
      glyph(mark), el('span', { text: title }), el('small', { text: hint }), glyph('arrow'),
    ])));
}

export function showQuestions(prepare) {
  const dialog = sheet({ title: '常用问题', description: '选好后可以改一改再发。' });
  dialog.body.append(shortcuts((...args) => { dialog.close(); prepare(...args); }));
}

export function showHistory(resume) {
  const dialog = sheet({ title: '最近对话', description: '仅在这个标签页里保留最近 8 段对话和草稿。' });
  for (const item of recentChats) {
    const first = item.messages.find(row => row.role === 'user');
    const last = item.messages.findLast(row => row.role === 'user');
    const title = first?.content || item.draft;
    const meta = [momentLabel(last?.sent_at), item.draft.trim() ? '有未发出的草稿' : ''].filter(Boolean).join(' · ');
    const open = el('button', { class: 'chat-history__open', onClick: () => { dialog.close(); resume(item); } }, [
      el('span', { text: title }), meta ? el('small', { class: 'muted', text: meta }) : null,
    ]);
    const remove = el('button', { class: 'btn', 'aria-label': '删除这段对话', onClick: async () => {
      if (!await confirmDialog({ title: '删除这段对话？', message: '对话和其中的草稿将被清除，已保存的记录会保留。', danger: true, confirmText: '删除' })) return;
      forgetChat(item); row.remove();
      if (!recentChats.length) dialog.close();
    } }, [glyph('trash')]);
    const row = el('div', { class: 'chat-history' }, [open, remove]);
    dialog.body.append(row);
  }
}

const spanLabel = (a, b) => `${timeOfDay(a)}–${timeOfDay(b)}`;

function showGaps(gaps, prepare) {
  const dialog = sheet({ title: '今天还有哪些空档？', description: '已扣除课表和保存的安排。点一段时间，问问助手能做什么。' });
  const filters = el('div', { class: 'gap-filter' });
  const list = el('div', { 'aria-live': 'polite' });
  dialog.body.append(filters, list);
  for (const minutes of [0, 30, 45, 60, 90]) {
    const button = el('button', { text: minutes ? `${minutes} 分` : '全部', title: minutes ? `至少 ${minutes} 分钟` : '全部空档',
      onClick: () => choose(button, minutes) });
    filters.append(button);
  }
  function choose(button, minutes) {
    for (const option of filters.children) option.setAttribute('aria-pressed', String(option === button));
    list.replaceChildren();
    for (const [start, end] of gaps) {
      if (end - start < minutes) continue;
      const time = spanLabel(start, end);
      list.append(el('button', { class: 'chat-choice', onClick: () => {
        dialog.close();
        const duration = minutes ? `用其中连续 ${minutes} 分钟` : '利用这段空档';
        prepare(`今天 ${time} 有空，想${duration}处理一件待办。帮我选一件合适的，写清楚怎么开始。只给建议。`);
      } }, [el('span', { text: time }), el('small', { class: 'muted', text: `${end - start} 分钟` }), glyph('arrow')]));
    }
    if (!list.children.length) list.append(el('p', { class: 'muted', text: `今天没有连续 ${minutes} 分钟的空档。` }));
  }
  choose(filters.firstChild, 0);
}

export function welcomePanel(prepare, signal) {
  const summary = el('div', { class: 'assistant-today' });
  const date = el('p', { class: 'small muted' });
  const start = shortcuts(prepare);
  const node = el('div', { class: 'assistant-welcome' }, [date, el('h1', { text: '今天想做什么？' }), summary, start]);
  let ticket = 0;
  function update() {
    if (node.hidden || signal.aborted) return;
    const turn = ++ticket;
    const today = ymd();
    const count = repo.listTodos().filter(row => !row.done).length;
    const path = '/schedules?date=' + today;
    date.textContent = dayName(today);
    const todo = el('a', { href: '#/tasks', text: `${count} 项待办`, onClick: e => followLink(e, '/tasks') });
    const schedule = el('a', { href: '#' + path, text: '查看今天', onClick: e => followLink(e, path) });
    summary.replaceChildren(todo, schedule);
    readTimetable({ start: today, end: today }).then(calendar => {
      if (signal.aborted || node.hidden || ticket !== turn || !calendar.connected || today !== ymd()) return;
      if (calendar.event_count > calendar.events.length) return;
      const now = new Date();
      const gaps = remainingGaps(repo.scheduleOn(today) || { date: today, items: [] }, calendar.events, now.getHours() * 60 + now.getMinutes());
      if (!gaps) return;
      if (!gaps.length) { schedule.textContent = '今天已排满'; return; }
      const [a, b] = gaps[0];
      const button = el('button', { class: 'today-gap', 'aria-haspopup': 'dialog', title: '查看全部空档',
        onClick: () => showGaps(gaps, prepare) }, [`${spanLabel(a, b)} 有空`, glyph('down')]);
      schedule.replaceWith(button);
    }).catch(() => { /* 读取失败时保留去安排表的入口。 */ });
  }
  const timer = setInterval(() => { if (!document.hidden && !node.hidden) update(); }, 60000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  window.addEventListener('focus', update, { signal });
  return { node, start, update };
}
