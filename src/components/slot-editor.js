/** 手动修改一项安排。只替换选中的行，保留同日其他条目的完成状态和专注分段。 */
import { el, glyph, isComposing } from '../dom.js';
import { sheet, confirmDialog } from '../ui.js';
import { dayName, freeSlot, slotConflict, validDay } from '../planning.js';
import { dailyScheduleRows, timeOfDay, timeRange, minuteOfDay, validateSchedule } from '../schedule-data.js';
import { readTimetable, ensureScheduleAvailable } from '../study.js';
import { sharedMode } from '../sync.js';
import { ownerLabel } from './todo-list.js';
import { quickDates } from './date-tools.js';
import * as repo from '../repo.js';

function pickTask(onPick) {
  const dialog = sheet({ title: '安排哪项待办' });
  const list = el('div');
  const input = el('input', { class: 'field', type: 'search', 'aria-label': '查找待办', placeholder: '搜待办或事项名称', onInput: paint });
  dialog.body.append(el('div', { class: 'picker__search' }, [input]), list);
  function paint() {
    const needle = input.value.trim().toLowerCase();
    list.replaceChildren();
    for (const todo of repo.listTodos()) {
      if (todo.done) continue;
      const owner = ownerLabel(todo.thread_id);
      if (needle && !`${todo.title} ${owner}`.toLowerCase().includes(needle)) continue;
      list.append(el('button', {
        class: 'pick-row', onClick: () => { dialog.close(); onPick(todo); },
      }, [el('span', { class: 'pick-row__title', text: todo.title }), el('span', { class: 'tiny muted', text: owner })]));
    }
    if (!list.childElementCount) list.append(el('p', { class: 'empty', text: needle ? '没有匹配的待办' : '没有未完成的待办' }));
  }
  paint();
}

const field = (label, input) => el('label', { class: 'input-block' }, [label, input]);

export function editSlot({ date, index = -1, todo = null, onSaved, preview = null }) {
  const sourceDate = date;
  const source = preview?.schedule || repo.scheduleOn(date);
  let schedule = source;
  const original = source?.items[index];
  const localIndex = () => date === sourceDate ? index : -1;
  const linked = original?.todo_id && repo.getTodo(original.todo_id);
  const range = original && timeRange(original.time);
  let saving = false;
  let request = 0;
  let events = [];
  let touched = !!original;
  let duration = range ? range[1] - range[0] : 30;
  const saveText = preview ? '更新草案' : '保存';
  const save = el('button', { class: 'btn btn--primary grow', text: saveText, onClick: () => submit() });
  const dialog = sheet({
    title: preview ? (original ? '修改草案' : '给草案加一项') : original ? '修改安排' : todo ? '给待办排时间' : '添加安排',
    description: preview ? dayName(date) + '，只修改这张草案。' : '',
    canDismiss: () => !saving,
    footer: ({ close }) => el('div', { class: 'row' }, [el('button', { class: 'btn grow', text: '取消', onClick: close }), save]),
  });
  const name = el('input', {
    class: 'field', value: original?.text || todo?.title || '', placeholder: '这段时间做什么', maxLength: 2000, 'aria-label': '安排内容',
    onKeydown: event => { if (event.key === 'Enter' && !isComposing(event)) submit(); },
  });
  const bind = el('button', { class: 'text-link', onClick: () => pickTask(task => {
    if (!name.value.trim() || name.value === todo?.title) name.value = task.title;
    todo = task;
    showLink();
  }) }, [glyph('tasks'), '从待办选择']);
  const binding = el('div', { class: 'slot-binding' });
  function showLink() {
    const task = linked || todo;
    binding.replaceChildren();
    if (task) binding.append(el('span', { text: `与「${task.title}」同步勾选` }));
    if (original) return;
    if (task) binding.append(el('button', { class: 'text-link', text: '解除关联', onClick: () => { todo = null; showLink(); } }));
    else binding.append(bind);
  }
  const dateInput = el('input', { type: 'date', value: date, class: 'field', 'aria-label': '安排日期', onChange: () => {
    if (!validDay(dateInput.value)) return;
    date = dateInput.value;
    schedule = date === sourceDate ? source : repo.scheduleOn(date);
    if (original) {
      removeButton.hidden = date !== sourceDate;
      save.textContent = date === sourceDate ? '保存' : '移动并保存';
    }
    loadDay();
  } });
  const timeInput = (label, value) => el('input', {
    class: 'field', type: 'time', 'aria-label': label, value: value === 1440 ? '00:00' : value != null ? timeOfDay(value) : '',
    onInput: event => {
      touched = true;
      if (event.target === end) duration = null;
      else if (duration) {
        const from = minuteOfDay(start.value);
        if (from != null) end.value = from + duration <= 1440 ? timeOfDay((from + duration) % 1440) : '';
      }
      previewTime();
    },
  });
  const start = timeInput('开始时间', range?.[0]);
  const end = timeInput('结束时间', range?.[1]);
  const timing = el('div', { class: 'slot-time' }, [field('开始时间', start), field('结束时间', end)]);
  const durations = el('div', { class: 'quick-dates' }, [15, 30, 60, 90].map(minutes => el('button', {
    text: `${minutes} 分钟`, onClick: () => {
      const from = minuteOfDay(start.value);
      if (from == null || from + minutes > 1440) {
        error.textContent = from == null ? '请先填开始时间。' : '这段时间会跨天，请缩短时长或提前开始。';
        return;
      }
      touched = true;
      duration = minutes;
      end.value = timeOfDay((from + minutes) % 1440);
      previewTime();
    },
  })));
  const notice = el('p', { class: 'slot-note muted small', role: 'status' });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const readStatus = el('p', { class: 'small muted', role: 'status' });
  const focus = el('input', { type: 'checkbox', checked: !!original?.focus, onChange: () => { rhythm.hidden = !focus.checked; } });
  const part = (key, fallback, min, max) => el('input', {
    class: 'field', type: 'number', min, max, inputMode: 'numeric', value: original?.focus?.[key] ?? fallback,
  });
  const work = part('work_minutes', 25, 1, 480);
  const session = part('session_minutes', 25, 5, 90);
  const rest = part('break_minutes', 5, 0, 30);
  const rhythm = el('div', { class: 'slot-time', hidden: !focus.checked }, [
    field('净专注（分）', work), field('每段（分）', session), field('休息（分）', rest),
  ]);
  dialog.body.append(name, binding);
  if (!preview) dialog.body.append(field('安排日期', dateInput), quickDates(dateInput));
  dialog.body.append(timing, durations, notice, readStatus,
    el('label', { class: 'slot-focus' }, [focus, '分段专注，穿插休息']), rhythm, error);
  const removeButton = el('button', { class: 'text-link todo-remove', text: '移除此项安排', onClick: async () => {
    if (preview) { submit(true); return; }
    if (await confirmDialog({ title: '从这天移除？', message: `只移除「${original.text}」这项安排，关联的待办和事项会保留。`,
      confirmText: '移除', danger: true })) submit(true);
  } });
  if (original) dialog.body.append(removeButton);
  showLink();
  loadDay();

  function time() { return `${start.value}–${end.value === '00:00' ? '24:00' : end.value}`; }
  function previewTime() {
    error.textContent = '';
    const span = timeRange(time());
    notice.textContent = '';
    if (!span) return;
    const [from, to] = span;
    const rows = dailyScheduleRows(schedule || { date, items: [] }, events);
    const clash = rows.find(row => !row.cancelled && row.index !== localIndex() && row.start < to && row.end > from);
    notice.dataset.conflict = String(!!clash);
    notice.textContent = clash ? `与 ${clash.time} 的「${clash.text}」重叠`
      : `共 ${to - from} 分钟${to === 1440 ? '，到当天午夜结束' : ''}`;
  }
  async function loadDay() {
    const ticket = ++request;
    events = [];
    if (!touched) { start.value = ''; end.value = ''; }
    readStatus.textContent = !preview && sharedMode ? '正在核对课表…' : '';
    try {
      const result = preview || await readTimetable({ start: date, end: date });
      if (ticket !== request || !dialog.panel.isConnected || saving) return;
      events = result.events;
      readStatus.textContent = '';
      if (!touched) {
        const slot = freeSlot(schedule || { date, items: [] }, events);
        if (slot) { start.value = slot[0]; end.value = slot[1] === '24:00' ? '00:00' : slot[1]; }
        else readStatus.textContent = '当天剩余时间不足半小时，可以自己选个时段。';
      }
      previewTime();
    } catch (err) {
      if (ticket === request) readStatus.textContent = `${err.message} 保存时会重新核对。`;
    }
  }

  async function prepareChange(day, previous, items) {
    const draft = { date: day, title: previous?.title || `${dayName(day)}的安排`, items };
    if (previous?.overlap_approval) draft.overlap_reason = previous.overlap_reason;
    validateSchedule(draft);
    const availability = await ensureScheduleAvailable(draft);
    if (!dialog.panel.isConnected) return;
    if (availability.overlap_approval) {
      const conflicts = availability.conflicts.map(row => {
        const item = items[row.index];
        return `${item.time}「${item.text}」与${row.events.map(e => `「${e.title || '有事'}」`).join('、')}重叠`;
      });
      const approved = await confirmDialog({ title: `保留 ${day} 的重叠时段？`, message: conflicts.join('\n'), confirmText: '保留并保存' });
      if (!approved) return;
      draft.overlap_approval = availability.overlap_approval;
    }
    return { draft, version: previous?.updated_at || null };
  }

  async function submit(remove = false) {
    if (saving) return;
    const moving = original && date !== sourceDate;
    const items = [...(schedule?.items || [])];
    error.textContent = '';
    saving = true;
    const controls = dialog.panel.querySelectorAll('input, button');
    controls.forEach(control => { control.disabled = true; });
    save.textContent = '保存中…';
    try {
      if (!validDay(dateInput.value) || dateInput.value !== date) throw new Error('请选择安排日期。');
      if (remove) {
        if (moving || !original) return;
        items.splice(index, 1);
      } else {
        if (!name.value.trim()) throw new Error('请写下这段时间要做的事。');
        if (!timeRange(time())) throw new Error('请填写同一天的起止时间，结束要晚于开始。');
        const clash = slotConflict(items, time(), localIndex());
        if (clash) throw new Error(`与 ${clash.time} 的「${clash.text}」重叠，请换个时段。`);
        const item = { ...(original || { done: false, todo_id: todo?.id || null, thread_id: todo?.thread_id || null }),
          text: name.value.trim(), time: time() };
        if (focus.checked) item.focus = { work_minutes: work.valueAsNumber, session_minutes: session.valueAsNumber, break_minutes: rest.valueAsNumber };
        else delete item.focus;
        if (original && !moving) items[index] = item;
        else items.push(item);
      }
      if (preview) {
        await preview.apply(items);
        dialog.close();
        return;
      }
      const target = await prepareChange(date, schedule, items);
      if (!target) return;
      const changes = [target];
      if (moving) {
        const remaining = source.items.filter((_, i) => i !== index);
        const origin = await prepareChange(sourceDate, source, remaining);
        if (!origin) return;
        changes.push(origin);
      }
      if (!dialog.panel.isConnected) return;
      await repo.saveEditedSchedules(changes);
      dialog.close();
      onSaved(date, remove, localIndex() === -1 ? items.length - 1 : index);
    } catch (err) {
      error.textContent = err.message;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      saving = false;
      save.textContent = moving ? '移动并保存' : saveText;
      controls.forEach(control => { control.disabled = false; });
    }
  }
}
