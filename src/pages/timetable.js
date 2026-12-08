import { el } from '../dom.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { readTimetable } from '../study.js';
import { todayYmd } from '../repo.js';
import { setChatDraft } from '../assistant.js';
import { go, replaceRouteQuery } from '../router.js';

let controller = null;
export function destroy() { controller?.abort(); controller = null; }

export async function render({ query = new URLSearchParams() } = {}) {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal;
  const page = el('div', { class: 'overview-page timetable-page' });
  const body = el('div', { 'aria-live': 'polite' });
  let date = /^\d{4}-\d{2}-\d{2}$/.test(query.get('date') || '') ? query.get('date') : todayYmd();
  let ticket = 0;
  const dateInput = el('input', { class: 'field', type: 'date', value: date, 'aria-label': '查看哪天的课表', onChange: () => {
    if (!dateInput.value) return;
    date = dateInput.value;
    replaceRouteQuery({ date });
    paint();
  } });
  const chat = el('button', { class: 'btn btn--primary', text: '和 AI 调整课表', onClick: () => {
    setChatDraft(`帮我查看 ${date} 的课表，我想调整课程或有事时间。`);
    go('/assistant');
  } });
  page.append(topbar({ back: true, title: '课表', actions: [chat], backFallback: () => `/schedules?date=${date}` }),
    el('div', { class: 'timetable-tools' }, [dateInput,
      el('a', { href: 'https://39.96.206.228/my/', text: '打开去哪儿自习', class: 'btn' })]), body);
  async function paint() {
    const current = ++ticket;
    body.replaceChildren(el('p', { class: 'muted', text: '正在读取课表…' }));
    try {
      const result = await readTimetable({ start: date, end: date });
      if (signal.aborted || current !== ticket) return;
      body.replaceChildren();
      if (!result.connected) {
        body.append(el('p', { class: 'muted', text: '请在正式站查看已关联的自习课表。' }));
      } else if (!result.events.length) {
        body.append(el('p', { class: 'overview-empty', text: '这天没有课程或已录入的有事时间。' }));
      } else {
        body.append(el('p', { class: 'small muted', text: '这些时段已占用，安排其他任务时会避开。' }), busyTimes(result.events));
      }
    } catch (error) {
      if (signal.aborted || current !== ticket) return;
      body.replaceChildren(el('p', { class: 'form-error', role: 'alert', text: error.message }),
        el('button', { class: 'btn btn--primary', text: '重新读取', onClick: paint }));
    }
  }
  window.addEventListener('focus', paint, { signal });
  paint();
  bindStickyTopbar(page);
  return page;
}

export function busyTimes(events) {
  return el('div', { class: 'timetable-busy' }, events.map((event) => el('div', { class: 'timetable-event' }, [
    el('span', { class: 'timetable-event__time', text: `${event.start_time}–${event.end_time}` }),
    el('div', {}, [el('span', { text: event.title || '有事' }),
      event.place ? el('p', { class: 'small muted', text: [event.place, event.room].filter(Boolean).join(' · ') }) : null]),
  ])));
}
