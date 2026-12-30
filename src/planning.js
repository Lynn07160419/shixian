/** 日历、清单与快速输入共享的本地日历日规则。 */
import { addDays, parseYmd, ymd } from './format.js';
import { dailyScheduleRows, timeOfDay, timeRange } from './schedule-data.js';

export function validDay(value) {
  return /^\d{4}-\d\d-\d\d$/.test(value || '') && ymd(parseYmd(value)) === value;
}

export function weekOf(day) {
  const monday = addDays(day, -((parseYmd(day).getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function dayName(day, today = ymd()) {
  const d = parseYmd(day);
  const year = d.getFullYear() === parseYmd(today).getFullYear() ? '' : `${d.getFullYear()} 年 `;
  return `${year}${d.getMonth() + 1} 月 ${d.getDate()} 日 周${'日一二三四五六'[d.getDay()]}`;
}

export function groupTasks(todos, today = ymd()) {
  const groups = { overdue: [], today: [], soon: [], later: [], undated: [], done: [] };
  const end = addDays(today, 7);
  for (const todo of todos) {
    const day = todo.due_date;
    if (todo.done) groups.done.push(todo);
    else if (!day) groups.undated.push(todo);
    else if (day < today) groups.overdue.push(todo);
    else if (day === today) groups.today.push(todo);
    else if (day <= end) groups.soon.push(todo);
    else groups.later.push(todo);
  }
  groups.done.sort((a, b) => (b.done_at || '').localeCompare(a.done_at || '') || b.id - a.id);
  return groups;
}

// 只提示，不自动改日期或删去用户输入。没有年份的月日取下一次有效日期。
export function suggestedDay(text, today = ymd()) {
  const match = /^\s*(今天|明天|后天|大后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|(?:\d{4}[-年])?\d{1,2}(?:月\d{1,2}[日号]|[/-]\d{1,2}(?![\d./-])))/.exec(text);
  if (!match) return null;
  const token = match[1];
  const relative = ['今天', '明天', '后天', '大后天'].indexOf(token);
  if (relative >= 0) return addDays(today, relative);
  if (/周|星期/.test(token)) {
    const day = weekOf(today)['一二三四五六日'.indexOf(token.at(-1).replace('天', '日'))];
    if (token.startsWith('下') || (day < today && !/^[本这]/.test(token))) return addDays(day, 7);
    return day;
  }
  const numbers = token.match(/\d+/g).map(Number);
  const explicit = numbers.length === 3;
  const year = explicit ? numbers.shift() : parseYmd(today).getFullYear();
  const suffix = numbers.map(n => String(n).padStart(2, '0')).join('-');
  for (let next = year; next <= year + (explicit ? 0 : 8); next++) {
    const value = `${next}-${suffix}`;
    if (validDay(value) && (explicit || value >= today)) return value;
  }
  return null;
}

export function upcomingDays(today = ymd()) {
  return [['今天', today], ['明天', addDays(today, 1)], ['后天', addDays(today, 2)], ['下周一', addDays(weekOf(today)[0], 7)]]
    .filter(([, date], i, options) => options.findIndex(row => row[1] === date) === i);
}

/** 给手动安排找一段完整空档，按一刻钟对齐，避开当天已有的任务和未取消的课。 */
export function freeSlot(schedule, events, duration = 30, now = new Date()) {
  const current = schedule.date === ymd(now) ? now.getHours() * 60 + now.getMinutes() : 0;
  const round = n => Math.ceil(n / 15) * 15;
  let start = round(Math.max(current, 8 * 60));
  for (const row of dailyScheduleRows(schedule, events)) {
    if (row.cancelled || row.start == null || row.end == null || row.start > 1440) continue;
    if (start + duration <= row.start) break;
    start = round(Math.max(start, row.end));
  }
  return start + duration <= 1440 ? [timeOfDay(start), timeOfDay(start + duration)] : null;
}

export function slotConflict(items, time, except = -1) {
  const a = timeRange(time);
  if (!a) return null;
  return items.find((item, index) => {
    const b = timeRange(item.time);
    return index !== except && b && a[0] < b[1] && b[0] < a[1];
  }) || null;
}

/** 从此刻到午夜的整段空档。时段不完整时不推断空闲。 */
export function remainingGaps(schedule, events, from) {
  const gaps = [];
  let cursor = from;
  for (const row of dailyScheduleRows(schedule, events)) {
    if (row.cancelled) continue;
    if (row.start == null || row.end == null || row.end > 1440 || row.start >= row.end) return null;
    if (row.start > cursor) gaps.push([cursor, row.start]);
    cursor = Math.max(cursor, row.end);
  }
  if (cursor < 1440) gaps.push([cursor, 1440]);
  return gaps;
}
