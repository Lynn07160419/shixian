import { el } from '../dom.js';
import { parseYmd, shortDate, ymd } from '../format.js';
import { dayName, upcomingDays, weekOf } from '../planning.js';

export function quickDates(input) {
  const controls = upcomingDays().map(([label, date]) => el('button', {
    type: 'button', text: label, title: date, value: date,
    onClick: () => {
      input.value = date;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
  }));
  const sync = () => controls.forEach(node => node.setAttribute('aria-pressed', String(input.value === node.value)));
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);
  sync();
  return el('div', { class: 'quick-dates', role: 'group', 'aria-label': '快捷日期' }, controls);
}

export function weekdays(day, marked, onPick) {
  const today = ymd();
  return el('div', { class: 'weekdays', role: 'group', 'aria-label': '选择日期' }, weekOf(day).map((date, i) => {
    const hasPlan = marked.has(date);
    return el('button', {
      type: 'button', dataset: { date, planned: String(hasPlan) },
      'aria-label': dayName(date) + (hasPlan ? '，有安排' : ''),
      'aria-current': date === today ? 'date' : null, 'aria-pressed': String(day === date),
      title: shortDate(date) + (hasPlan ? ' 有安排' : ''), onClick: () => onPick(date),
    }, [
      el('span', { text: '一二三四五六日'[i] }), el('strong', { text: parseYmd(date).getDate() }),
    ]);
  }));
}
