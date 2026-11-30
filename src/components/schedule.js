import { el } from '../dom.js';
import { sheet } from '../ui.js';
import { followLink } from '../router.js';
import * as repo from '../repo.js';
import { validateSchedule } from '../schedule-data.js';
import { ensureScheduleAvailable, checkSchedule, ScheduleConflict } from '../study.js';

export function scheduleTable(schedule, { interactive = false, onChange } = {}) {
  const body = el('tbody');
  for (const [index, item] of schedule.items.entries()) {
    const todo = item.todo_id ? repo.dump().todos.find((row) => row.id === item.todo_id) : null;
    const done = todo ? todo.done : item.done;
    const thread = repo.getThread(todo?.thread_id || item.thread_id);
    const path = todo ? `${todo.thread_id ? `/thread/${todo.thread_id}/todos` : '/'}?todo=${todo.id}`
      : thread ? `/thread/${thread.id}` : null;
    const text = path ? el('a', { text: item.text, href: `#${path}`, dataset: { navKey: `schedule:${schedule.id || schedule.date}:${index}` },
      onClick: (event) => followLink(event, path) }) : el('span', { text: item.text });
    const checkbox = interactive ? el('button', {
      class: 'schedule-check', type: 'button', role: 'checkbox', 'aria-checked': String(done),
      'aria-label': `${done ? '重新打开' : '完成'}「${item.text}」`,
      dataset: { scheduleItem: String(index) }, text: done ? '✓' : '',
      onClick: () => onChange(index, !done),
    }) : null;
    body.appendChild(el('tr', { dataset: { done: String(done) } }, [
      el('td', { class: 'schedule-table__time', text: item.time || '待安排' }),
      el('td', {}, [el('div', { class: 'schedule-table__item' }, [checkbox, text])]),
    ]));
  }
  return el('table', { class: 'schedule-table' }, [
    el('thead', {}, [el('tr', {}, [el('th', { scope: 'col', text: '时间' }), el('th', { scope: 'col', text: '安排' })])]), body,
  ]);
}

export function confirmSchedule(draft, { availability } = {}) {
  const reviewedVersion = repo.scheduleOn(draft.date)?.updated_at || null;
  const preview = { ...draft, items: draft.items.map((item) => ({ ...item, done: false })) };
  validateSchedule(preview);
  return new Promise((resolve, reject) => {
    let settled = false;
    let saving = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const error = el('p', { class: 'form-error', role: 'alert' });
    const overlap = el('div', { class: 'schedule-overlap small', hidden: true });
    let reviewedApproval = availability?.overlap_approval || null;
    const confirm = el('button', { class: 'btn btn--primary', text: '就按这个安排', onClick: submit });
    const adjust = el('button', { class: 'btn', text: '再调整', onClick: () => dialog.close() });
    const dialog = sheet({
      title: draft.title, description: `${draft.date}${repo.scheduleOn(draft.date) ? ' · 确认后更新这天的安排' : ''}`,
      canDismiss: () => !saving, onClose: () => { if (!saving) finish(null); },
      footer: () => el('div', { class: 'row' }, [adjust, confirm]),
    });
    dialog.body.append(scheduleTable(preview), overlap, error);
    function review(result) {
      reviewedApproval = result?.overlap_approval || null;
      overlap.hidden = !reviewedApproval;
      overlap.replaceChildren();
      if (reviewedApproval) {
        overlap.append(el('p', { text: `按你的要求：${draft.overlap_reason}` }));
        const rows = [...new Set(result.conflicts.flatMap(row => row.events || [])
          .map(event => `${event.start_time}–${event.end_time}「${event.title || '有事'}」`))];
        overlap.append(el('p', { text: `与已有占用重叠：${rows.join('、')}。确认后保留这些占用，并同时保存本次安排。` }));
      }
      confirm.textContent = reviewedApproval ? '仍按指定时间保存' : '就按这个安排';
    }
    review(availability);
    async function submit() {
      if (saving) return;
      saving = true;
      confirm.disabled = adjust.disabled = true;
      confirm.textContent = '正在保存…';
      error.textContent = '';
      try {
        const latest = await ensureScheduleAvailable(draft);
        if (latest.overlap_approval && latest.overlap_approval !== reviewedApproval) {
          review(latest);
          error.textContent = '课表刚有变化，请核对上面的重叠时段，再确认保存。';
          return;
        }
        const accepted = { ...draft };
        if (latest.overlap_approval) accepted.overlap_approval = latest.overlap_approval;
        const saved = await repo.saveSchedule(accepted, { expectedScheduleVersion: reviewedVersion });
        finish(saved);
        dialog.close();
      } catch (failure) {
        if (failure.code === 'schedule_conflict') {
          if (!failure.outcome) {
            try {
              const latest = await checkSchedule(draft);
              if (draft.overlap_reason?.trim() && latest.overlap_approval) {
                review(latest);
                error.textContent = '课表刚有变化，请核对上面的重叠时段，再确认保存。';
                return;
              }
              failure = new ScheduleConflict(draft, { ...latest, conflicts: latest.conflicts.length ? latest.conflicts : [{ index: 0, error: failure.message }] });
            } catch (unavailable) { error.textContent = unavailable.message; return; }
          }
          settled = true;
          reject(failure);
          saving = false;
          dialog.close();
          return;
        }
        error.textContent = failure.message;
      } finally {
        saving = false;
        confirm.disabled = adjust.disabled = false;
        confirm.textContent = reviewedApproval ? '仍按指定时间保存' : '就按这个安排';
      }
    }
  });
}
