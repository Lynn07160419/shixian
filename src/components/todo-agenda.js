/** 总览按真实截止日分组。标题里的时间只影响当天的显示顺序。 */
import { el } from '../dom.js';
import { addDays, ymd } from '../format.js';
import { dayName } from '../planning.js';
import { timeOfDay, timeRange } from '../schedule-data.js';

// 只拆开明确的时段。「18:00 前提交」等截止要求仍属于正文。
function agendaItem(todo) {
  const plain = { todo, text: todo.title, start: 1440 };
  if (!todo.due_date) return plain;
  const match = /^(?:([^｜|\n]{1,16})[｜|]\s*)?(\d{1,2}[:：]\d{2}\s*[–—~～至到-]\s*\d{1,2}[:：]\d{2})(?:\s*[｜|]\s*|\s+)(\S[\s\S]*)$/.exec(todo.title);
  if (!match) return plain;
  const range = timeRange(match[2].replaceAll('：', ':'));
  if (!range) return plain;
  const text = match[1] ? `${match[1].trim()}　${match[3]}` : match[3].replace(/\s*[｜|]\s*/, '　');
  return { todo, text, start: range[0], end: range[1] };
}

export function agendaDays(open, today = ymd()) {
  // todosOfThread 已按截止日排好，同一时段及未注明时段的待办保留原顺序。
  const days = new Map();
  const tomorrow = addDays(today, 1);
  for (const todo of open) {
    const date = todo.due_date;
    if (!days.has(date)) {
      const overdue = !!date && date < today;
      const label = !date ? '未定日期' : date === today ? '今天' : date === tomorrow ? '明天'
        : (overdue ? '已逾期　' : '') + dayName(date, today);
      days.set(date, { date, label, tone: overdue ? 'danger' : date === today ? 'today' : 'normal', items: [] });
    }
    days.get(date).items.push(agendaItem(todo));
  }
  for (const day of days.values()) day.items.sort((a, b) => a.start - b.start);
  return [...days.values()];
}

// 预览只取第一句，完整标题留在原处，展开、编辑和检索都读原文。
export function agendaText({ todo, start, end, text }, expanded) {
  let first = text.split(/\n|[。；]\s*(?=\S)/, 1)[0].trim();
  if ([...first].length > 26) {
    first = [...first].slice(0, 26).join('').replace(/^(.{7,}?)，.*$/, '$1');
  }
  const clipped = first.length < text.length;
  if (!clipped && !end) return el('span', { class: 'todo__text', text });
  const parts = [];
  if (end) parts.push(el('span', { class: 'agenda-time' }, [
    timeOfDay(start), el('span', { class: 'agenda-end', text: '–' + timeOfDay(end) }),
  ]));
  parts.push(el('span', { class: 'agenda-title', text: clipped ? first + '…' : text }));
  const button = el('button', {
    class: 'todo__text agenda-preview', 'aria-label': todo.title,
    onClick: () => {
      if (expanded.has(todo.id)) expanded.delete(todo.id);
      else expanded.add(todo.id);
      draw();
    },
  });
  function draw() {
    const open = expanded.has(todo.id);
    button.setAttribute('aria-expanded', String(open));
    if (open) button.textContent = todo.title;
    else button.replaceChildren(...parts);
  }
  draw();
  return button;
}
