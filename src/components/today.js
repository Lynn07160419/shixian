/** 首页日程只看现在和接下来。和安排表共用天、时间段、停课与关联待办的判断。 */
import { el, glyph } from '../dom.js';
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
  const stamp = el('div', { class: 'day-stamp' }, [
    el('strong', { text: now.getDate() }),
    el('div', {}, [el('span', { text: `${now.getMonth() + 1} 月` }), el('span', { text: `星期${'日一二三四五六'[now.getDay()]}` })]),
  ]);
  const week = weekdays(date, new Set(repo.listSchedules().filter(row => row.items.length).map(row => row.date)), value => go(`/schedules?date=${value}`));
  const brief = el('div', { class: 'day-brief' });
  const details = link([], path, 'agenda', 'day-list');
  const message = el('p', { class: 'tiny muted', role: 'status' });
  const schedule = link([glyph('calendar'), '安排表', glyph('arrow')], path, 'schedules', 'home-schedule-link');
  const taskLink = link([glyph('tasks'), '待办清单', glyph('arrow')], '/tasks', 'tasks', 'home-task-link');
  const node = el('aside', { class: 'day-column', 'aria-label': '今天' }, [
    stamp, week, el('div', { class: 'day-content' }, [
      el('section', { class: 'agenda', 'aria-label': '今天的安排' }, [schedule, message, details]),
      el('section', { class: 'day-tasks' }, [taskLink, brief]),
    ]),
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
      next.push(el('p', { class: 'day-list__empty', text: all.length ? '今天没有后续安排了' : '今天还没有安排' }));
    }
    details.replaceChildren(...next);
    details.hidden = !next.length;
  }
  function paint() {
    const todos = repo.listTodos();
    const groups = groupTasks(todos, date);
    const count = todos.length - groups.done.length;
    const overdue = groups.overdue.length;
    const due = groups.today.length;
    brief.replaceChildren();
    if (overdue || due) {
      const urgent = link([], '/tasks?view=today', 'urgent', 'day-urgent');
      if (overdue) urgent.append(el('span', { class: 'day-overdue', text: `${overdue} 项逾期` }));
      if (due) urgent.append(el('span', { text: `${due} 项今天到期` }));
      brief.append(urgent);
    } else brief.append(el('span', { text: count ? `${count} 项未完成` : '暂无待办' }));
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
