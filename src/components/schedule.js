import { el } from '../dom.js';
import { followLink } from '../router.js';
import * as repo from '../repo.js';
import { validateSchedule, dailyScheduleRows } from '../schedule-data.js';
import { ensureScheduleAvailable, checkSchedule } from '../study.js';

const reviews = new Map();
const draftKey = draft => JSON.stringify(draft);
export function rememberScheduleDraft(draft, availability) {
  reviews.set(draftKey(draft), availability);
  if (reviews.size > 10) reviews.delete(reviews.keys().next().value);
}

export function scheduleTable(schedule, { interactive = false, onChange, events = [] } = {}) {
  const body = el('tbody');
  for (const item of dailyScheduleRows(schedule, events)) {
    const index = item.index;
    const todo = item.todo_id ? repo.dump().todos.find(row => row.id === item.todo_id) : null;
    const done = !item.fixed && (todo ? todo.done : item.done);
    const thread = !item.fixed && repo.getThread(todo?.thread_id || item.thread_id);
    const path = todo ? `${todo.thread_id ? `/thread/${todo.thread_id}/todos` : '/'}?todo=${todo.id}`
      : thread ? `/thread/${thread.id}` : null;
    const label = item.text + (item.place ? `（${item.place}）` : '');
    const text = path ? el('a', { text: label, href: `#${path}`, dataset: { navKey: `schedule:${schedule.id || schedule.date}:${index}` },
      onClick: event => followLink(event, path) }) : el('span', { text: label });
    const checkbox = interactive && item.checkable ? el('button', {
      class: 'schedule-check', type: 'button', role: 'checkbox', 'aria-checked': String(!!done),
      'aria-label': `${done ? '重新打开' : '完成'}「${item.text}」`,
      dataset: { scheduleItem: String(index) }, text: done ? '✓' : '',
      onClick: () => onChange(index, !done),
    }) : null;
    body.appendChild(el('tr', { dataset: { done: String(!!done), fixed: String(!!item.fixed), nested: String(!!item.nested) } }, [
      el('td', { class: 'schedule-table__time', text: item.time || '待安排' }),
      el('td', {}, [el('div', { class: 'schedule-table__item' }, [checkbox, text])]),
    ]));
  }
  return el('table', { class: 'schedule-table' }, [
    el('thead', {}, [el('tr', {}, [el('th', { scope: 'col', text: '时间' }), el('th', { scope: 'col', text: '安排' })])]), body,
  ]);
}

/** A persistent inline plan: reading or continuing the chat never cancels it. */
export function scheduleDraftPreview(draft, { saved = false, onSaved } = {}) {
  const preview = { ...draft, items: draft.items.map(item => ({ ...item, done: false })) };
  validateSchedule(preview);
  const version = repo.scheduleOn(draft.date)?.updated_at || null;
  const node = el('section', { class: 'schedule-draft', 'aria-label': '全天安排表', dataset: { saved: String(saved) } });
  const table = el('div');
  const note = el('p', { class: 'schedule-overlap small muted', hidden: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary', text: '保存安排', onClick: submit });
  node.append(el('h2', { text: `${draft.date} · 全天安排` }), table, note, error, save);
  let reviewed = reviews.get(draftKey(draft));
  let saving = false, busy = false;
  function sync() {
    save.disabled = saving || busy || saved || !reviewed;
    save.textContent = saving ? '正在保存…' : saved ? '已保存' : reviewed?.overlap_approval ? '按指定时间保存' : '保存安排';
  }
  function review(value) {
    reviewed = value;
    rememberScheduleDraft(draft, value);
    table.replaceChildren(scheduleTable(preview, { events: value.events || [] }));
    note.hidden = !value.overlap_approval;
    const names = [...new Set(value.conflicts.flatMap(row => row.events || []).map(event => `「${event.title || '有事'}」`))];
    note.textContent = value.overlap_approval ? `按你的要求，部分任务与${names.join('、')}同时进行，原日程保留。` : '';
    sync();
  }
  async function submit() {
    if (saving || busy || saved || !reviewed) return;
    saving = true; error.textContent = ''; sync();
    try {
      const latest = await ensureScheduleAvailable(draft);
      if (latest.overlap_approval && latest.overlap_approval !== reviewed.overlap_approval) {
        review(latest);
        error.textContent = '课表刚有变化，请核对这张表，再确认保存。';
        return;
      }
      const accepted = { ...draft };
      if (latest.overlap_approval) accepted.overlap_approval = latest.overlap_approval;
      const record = await repo.saveSchedule(accepted, { expectedScheduleVersion: version });
      saved = true; node.dataset.saved = 'true';
      onSaved?.(record);
    } catch (failure) {
      if (failure.code === 'schedule_conflict') {
        try { review(await checkSchedule(draft)); } catch { /* Keep the last visible plan. */ }
        error.textContent = '课表刚有变化，可以继续聊天调整这张表。';
      } else error.textContent = failure.message;
    } finally { saving = false; sync(); }
  }
  if (reviewed) review(reviewed);
  else {
    table.append(scheduleTable(preview)); sync();
    checkSchedule(draft).then(review).catch(failure => { error.textContent = failure.message; });
  }
  return { node, setBusy(value) { busy = value; sync(); } };
}
