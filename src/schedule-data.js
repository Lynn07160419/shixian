/** 安排表使用日历日期，条目保留原有顺序。 */
export function validateSchedule(schedule) {
  const { date, title, items } = schedule;
  const parsed = new Date(`${date}T12:00:00`);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(parsed.getTime()) || parsed.getFullYear() !== Number(date.slice(0, 4))
    || parsed.getMonth() + 1 !== Number(date.slice(5, 7)) || parsed.getDate() !== Number(date.slice(8))) {
    throw new Error('请选择有效的安排日期。');
  }
  if (typeof title !== 'string' || !title.trim() || title.length > 300) throw new Error('请填写安排表标题。');
  if (!Array.isArray(items) || items.length > 100) throw new Error('安排表最多包含 100 项自主安排。');
  if (schedule.overlap_reason !== undefined && (typeof schedule.overlap_reason !== 'string' || schedule.overlap_reason.length > 1000)) throw new Error('指定时段的说明格式不正确。');
  if (schedule.overlap_approval !== undefined && (typeof schedule.overlap_approval !== 'string' || !/^[a-f0-9]{64}$/.test(schedule.overlap_approval))) throw new Error('重叠安排的确认信息不正确。');
  for (const item of items) {
    if (!item || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 2000
      || typeof item.time !== 'string' || item.time.length > 50 || typeof item.done !== 'boolean') {
      throw new Error('安排条目格式不正确。');
    }
    for (const key of ['thread_id', 'todo_id']) {
      if (item[key] != null && (!Number.isSafeInteger(item[key]) || item[key] < 1)) throw new Error('安排的关联编号不正确。');
    }
    if (item.focus !== undefined) focusSegments(item);
  }
}

export function minuteOfDay(time) {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(time);
  if (!match) return null;
  const value = Number(match[1]) * 60 + Number(match[2]);
  return value <= 1440 ? value : null;
}
export const timeOfDay = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export function timeRange(time) {
  const values = String(time).split(/\s*[–—~～至到-]\s*/);
  if (values.length !== 2) return null;
  const [start, end] = values.map(minuteOfDay);
  return start !== null && end !== null && end > start ? [start, end] : null;
}

export function focusSegments(item) {
  const focus = item.focus;
  if (focus === undefined) return null;
  const range = timeRange(item.time);
  if (!focus || typeof focus !== 'object' || Array.isArray(focus)
    || Object.keys(focus).some(key => !['work_minutes', 'session_minutes', 'break_minutes'].includes(key))
    || !Number.isSafeInteger(focus.work_minutes) || focus.work_minutes < 1 || focus.work_minutes > 480
    || !Number.isSafeInteger(focus.session_minutes) || focus.session_minutes < 5 || focus.session_minutes > 90
    || !Number.isSafeInteger(focus.break_minutes) || focus.break_minutes < 0 || focus.break_minutes > 30 || !range) {
    throw new Error('学习任务请提供有效的起止时间、净学习分钟、每段分钟和休息分钟。');
  }
  const needed = focus.work_minutes + Math.floor((focus.work_minutes - 1) / focus.session_minutes) * focus.break_minutes;
  if (needed > range[1] - range[0]) throw new Error(`「${item.text}」净学习 ${focus.work_minutes} 分钟加休息至少需要 ${needed} 分钟，当前时段只有 ${range[1] - range[0]} 分钟。`);
  const result = [];
  let cursor = range[0], remaining = focus.work_minutes;
  while (remaining > 0) {
    const amount = Math.min(remaining, focus.session_minutes);
    result.push({ start: cursor, end: cursor + amount, kind: 'focus' });
    cursor += amount; remaining -= amount;
    if (remaining && focus.break_minutes) {
      result.push({ start: cursor, end: cursor + focus.break_minutes, kind: 'break' });
      cursor += focus.break_minutes;
    }
  }
  if (cursor < range[1]) result.push({ start: cursor, end: range[1], kind: 'buffer' });
  return result;
}

export function prepareScheduleDraft(draft) {
  const value = { ...draft, items: draft.items.map(item => ({ ...item, done: false })) };
  try {
    validateSchedule(value);
    for (const item of value.items) {
      const detailedTimes = item.text.match(/\d{1,2}:[0-5]\d\s*[–—~-]\s*\d{1,2}:[0-5]\d/g) || [];
      if (detailedTimes.length > 1 || !item.focus && /(?:净[学习工作]*\s*\d|每\s*\d+\s*(?:min|分钟)|番茄钟)/i.test(item.text)) {
        throw new Error(`「${item.text.slice(0, 30)}」请只写任务名称，并用 focus 填净学习、每段和休息分钟；具体分段由程序计算，不在文字中手写。`);
      }
    }
    for (let i = 0; i < value.items.length; i++) {
      const a = timeRange(value.items[i].time);
      if (!a) continue;
      for (let j = i + 1; j < value.items.length; j++) {
        const b = timeRange(value.items[j].time);
        if (b && a[0] < b[1] && a[1] > b[0]) throw new Error(`「${value.items[i].text}」与「${value.items[j].text}」时间重叠，请分开安排；用户明确同时进行的活动合成一个条目。`);
      }
    }
  } catch (error) {
    error.code = 'schedule_plan';
    error.outcome = { ok: false, retryable: true, code: error.code, error: error.message,
      instruction: '保留用户指定日期、地点和时段。学习净时长和番茄钟填入 focus，任务名称用短文字；修正后重新调用 propose_schedule，不询问用户重复确认原要求。' };
    throw error;
  }
  return { ...value, items: value.items.map(({ done, ...item }) => item) };
}

/**
 * Source calendar occurrences are display rows; they are never copied into personal tasks.
 * 一条安排 = 一行 = 一个勾选框。带专注节奏的任务把「专注 / 休息 / 机动」分段挂在这一行下面，
 * 分段只是时间说明，不另起可勾选或可点击的行。标了停课的课照常列出，但不算占用。
 */
export function dailyScheduleRows(schedule, events = []) {
  const fixed = events.filter(event => event.date === schedule.date).map(event => ({
    time: `${event.start_time}–${event.end_time}`, text: event.title || '有事', fixed: true, cancelled: !!event.cancelled,
    place: eventPlace(event),
    start: minuteOfDay(event.start_time), end: minuteOfDay(event.end_time),
  }));
  const busy = fixed.filter(row => !row.cancelled);
  const within = range => !!range && busy.some(row => row.start <= range[0] && row.end >= range[1]);
  const rows = schedule.items.map((item, index) => {
    const range = timeRange(item.time);
    const segments = focusSegments(item)?.map(segment => ({ ...segment,
      time: `${timeOfDay(segment.start)}–${timeOfDay(segment.end)}`, minutes: segment.end - segment.start }));
    return { ...item, index, segments, start: range?.[0] ?? 1441, end: range?.[1] ?? 1441, checkable: true, nested: within(range) };
  });
  return [...fixed, ...rows].sort((a, b) => a.start - b.start || Number(!!b.fixed) - Number(!!a.fixed));
}

/**
 * 课表地点。没填地点时课表里存的是占位的「待定」：它不是真实地点，安排表里不显示，
 * 免得看起来像「这件事还没定」。
 */
export function eventPlace(event) {
  const known = (value) => (value && String(value).trim() !== '待定' ? String(value).trim() : '');
  return [known(event.building) || known(event.place), known(event.room)].filter(Boolean).join(' ');
}

/** 课表标题里的「（停课）」改成单独的标记，划掉的只剩课程名。 */
export function cancelledLabel(title) {
  const text = String(title || '');
  const name = text.replace(/\s*[（(【[]\s*(?:已?取消|停课)\s*[）)】\]]\s*/g, ' ')
    .replace(/^\s*停课\s*[:：｜|—-]\s*|\s*停课\s*$/g, '').trim() || text;
  return { name, tag: /停课/.test(text) ? '停课' : '已取消' };
}
