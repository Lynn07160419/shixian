/** 首页日程只看现在和接下来。和安排表共用天、时间段、停课与关联待办的判断。 */
import { el } from '../dom.js';
import * as repo from '../repo.js';
import { followLink, go } from '../router.js';
import { ymd } from '../format.js';
import { groupTasks } from '../planning.js';
import { dailyScheduleRows } from '../schedule-data.js';
import { watchCalendar } from '../study.js';
import { weekdays } from './date-tools.js';

function link(label, path, key, className) {
  return el('a', { class: className, href: `#${path}`, dataset: { navKey: `home:${key}` },
    onClick: e => followLink(e, path) }, label);
}

export function todayOverview(signal) {
  const now = new Date();
  const date = ymd(now);
  const path = `/schedules?date=${date}`;
  const stamp = el('h2', { class: 'day-stamp', text: `${now.getMonth() + 1} 月 ${now.getDate()} 日　周${'日一二三四五六'[now.getDay()]}` });
  const week = weekdays(date, new Set(repo.listSchedules().filter(row => row.items.length).map(row => row.date)), value => go(`/schedules?date=${value}`));
  const brief = el('div', { class: 'day-brief' });
  const details = link([], path, 'agenda', 'day-list');
  const message = el('p', { class: 'tiny muted', role: 'status' });
  const schedule = link(['安排表'], path, 'schedules', 'home-schedule-link');
  const total = el('span', { class: 'day-total' });
  const taskLink = link(['待办清单', total], '/tasks', 'tasks', 'home-task-link');
  const heading = el('h2', { class: 'home-todos__heading', text: '随手待办' });
  const node = el('aside', { class: 'day-column', 'aria-label': '今天' }, [
    el('section', { class: 'agenda', 'aria-label': '今天的安排' }, [
      stamp, schedule, week, message, details,
    ]),
    el('div', { class: 'day-tasks' }, [heading, taskLink, brief]),
  ]);
  let events = [];
  let waiting = false;
  let failure = false;
  function paintSchedule() {
    const schedule = repo.scheduleOn(date) || { date, items: [] };
    const time = new Date();
    const minute = time.getHours() * 60 + time.getMinutes();
    const all = dailyScheduleRows(schedule, events).filter(item => !item.cancelled);
    const rows = all.filter(row => row.end > minute && !(repo.getTodo(row.todo_id)?.done ?? row.done));
    const next = rows.slice(0, 3).map(row => {
      const live = row.start <= minute;
      return el('div', { class: 'day-event', dataset: { live: String(live) } }, [
        el('span', { class: 'day-event__when', text: live ? '现在' : row.time.split(/\s*[–—~～至到-]\s*/)[0] || '待定' }),
        el('span', { class: 'day-event__name', text: row.text, title: `${row.time} ${row.text}` }),
        row.place ? el('span', { class: 'day-event__where', text: row.place }) : null,
      ]);
    });
    if (!next.length && !waiting && !failure) {
      next.push(el('p', { class: 'day-list__empty', text: all.length ? '暂无后续安排' : '今天无安排' }));
    }
    details.replaceChildren(...next);
    details.hidden = !next.length;
  }
  function paint() {
    const todos = repo.listTodos();
    heading.hidden = !repo.todosOfThread(null).length;
    const groups = groupTasks(todos, date);
    const count = todos.length - groups.done.length;
    const overdue = groups.overdue.length;
    const due = groups.today.length;
    brief.replaceChildren();
    total.hidden = !count || !!(overdue || due);
    total.textContent = `${count} 项`;
    if (overdue || due) {
      const urgent = link([], '/tasks?view=today', 'urgent', 'day-urgent');
      if (overdue) urgent.append(el('span', { class: 'day-overdue', text: `${overdue} 项逾期` }));
      if (due) urgent.append(el('span', { text: `${due} 项今天到期` }));
      brief.append(urgent);
    }
    paintSchedule();
  }
  const refresh = watchCalendar({
    signal, date: () => date,
    loading: () => {
      waiting = true; failure = false;
      message.textContent = '正在读取课表…';
    },
    ready: result => {
      events = result; waiting = false; message.replaceChildren(); paintSchedule();
    },
    failed: (_, retry) => {
      waiting = false; failure = true;
      message.replaceChildren('课表未更新 ', el('button', { text: '重试', onClick: retry }));
      paintSchedule();
    },
  });
  const clock = setInterval(paintSchedule, 30000);
  signal.addEventListener('abort', () => clearInterval(clock));
  refresh();
  return { node, paint };
}
