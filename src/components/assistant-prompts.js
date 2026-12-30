import { el, glyph } from '../dom.js';
import { companion } from './companion.js';
import { sheet, confirmDialog, toast } from '../ui.js';
import { followLink } from '../router.js';
import { remainingGaps } from '../planning.js';
import { ymd, momentLabel } from '../format.js';
import { timeOfDay } from '../schedule-data.js';
import * as repo from '../repo.js';
import { readTimetable } from '../study.js';
import { forgetChat, recentChats } from '../assistant.js';

const questions = [
  ['安排今天', '排一张今天的安排表，留出吃饭和休息时间。', 'plan'],
  ['先做什么', '今天先做哪三件事？', 'priorities'],
  ['跟进回复', '哪些事还在等回复？各拟一句跟进。', 'followups'],
  ['回顾一周', '回顾近七天的进展和待办。', 'weekly'],
];

function shortcuts(ask) {
  return el('div', { class: 'assistant-intents' }, questions.map(([title, prompt, intent]) =>
    el('button', { type: 'button', text: title, onClick: () => ask(prompt, { intent, label: title }) })));
}

export function showHistory(resume) {
  const dialog = sheet({ title: '最近对话' });
  for (const item of recentChats) {
    const first = item.messages.find(row => row.role === 'user');
    const last = item.messages.findLast(row => row.role === 'user');
    const title = first?.label || first?.content || item.draft;
    const meta = [momentLabel(last?.sent_at), item.draft.trim() ? '草稿' : ''].filter(Boolean).join(' · ');
    const open = el('button', { class: 'chat-history__open', onClick: () => { dialog.close(); resume(item); } }, [
      el('span', { text: title }), meta ? el('span', { class: 'muted', text: meta }) : null,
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

function showGaps(gaps, date, ask) {
  const dialog = sheet({ title: '今天的空档' });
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
        const now = new Date();
        const from = Math.max(start, now.getHours() * 60 + now.getMinutes());
        if (ymd(now) !== date || end - from < (minutes || 1)) {
          toast('这段时间已不够用，请重新选择。');
          return;
        }
        const to = minutes ? from + minutes : end;
        const when = spanLabel(from, to);
        ask(`今天 ${when} 适合做哪件待办？`, { intent: 'gap', label: `${when} 做什么？`,
          source: { slot: { date, start: from, end: to } } });
      } }, [el('span', { text: time }), el('span', { class: 'muted', text: `${end - start} 分钟` })]));
    }
    if (!list.children.length) list.append(el('p', { class: 'muted', text: `今天没有连续 ${minutes} 分钟的空档。` }));
  }
  choose(filters.firstChild, 0);
}

export function welcomePanel(ask, signal) {
  const summary = el('div', { class: 'assistant-today' });
  const start = shortcuts(ask);
  const node = el('div', { class: 'assistant-welcome' }, [companion({ changeable: true }), summary, start]);
  let ticket = 0;
  function update() {
    if (node.hidden || signal.aborted) return;
    const turn = ++ticket;
    const today = ymd();
    const count = repo.listTodos().filter(row => !row.done).length;
    const path = '/schedules?date=' + today;
    const todo = el('a', { href: '#/tasks', text: `${count} 项待办`, onClick: e => followLink(e, '/tasks') });
    const schedule = el('a', { href: '#' + path, text: '查看今天', onClick: e => followLink(e, path) });
    summary.replaceChildren(...(count ? [todo, schedule] : [schedule]));
    readTimetable({ start: today, end: today }).then(calendar => {
      if (signal.aborted || node.hidden || ticket !== turn || !calendar.connected || today !== ymd()) return;
      if (calendar.event_count > calendar.events.length) return;
      const now = new Date();
      const gaps = remainingGaps(repo.scheduleOn(today) || { date: today, items: [] }, calendar.events, now.getHours() * 60 + now.getMinutes());
      if (!gaps) return;
      if (!gaps.length) { schedule.textContent = '今天已排满'; return; }
      const [a, b] = gaps[0];
      const button = el('button', { class: 'today-gap', 'aria-haspopup': 'dialog', title: '查看全部空档',
        onClick: () => showGaps(gaps, today, ask) }, [`${spanLabel(a, b)} 有空`]);
      schedule.replaceWith(button);
    }).catch(() => { /* 读取失败时保留去安排表的入口。 */ });
  }
  const timer = setInterval(() => { if (!document.hidden && !node.hidden) update(); }, 60000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  window.addEventListener('focus', update, { signal });
  return { node, start, update };
}
