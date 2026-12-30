import { sharedMode, SignInRequired } from './sync.js';

async function call(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch('/api/shixian/study/' + path, {
      method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new Error('暂时连不上自习平台，请稍后重试。'); }
  if (response.status === 401) throw new SignInRequired();
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '自习平台请求没有完成，请重试。');
  return value;
}

export async function readTimetable({ start, end } = {}) {
  if (!sharedMode) return { connected: false, events: [], courses: [] };
  const query = new URLSearchParams();
  if (start) query.set('start', start);
  if (end) query.set('end', end);
  return call('calendar?' + query);
}

export const createCourse = (course) => call('courses', { method: 'POST', body: { place: '待定', recurrence: { freq: 'none' }, ...course } });
export const changeCourse = (id, body) => call('courses/' + encodeURIComponent(id), { method: 'PATCH', body });
export const deleteCourse = (id, body) => call('courses/' + encodeURIComponent(id), { method: 'DELETE', body });
export const queryClassrooms = (query) => call('classrooms', { method: 'POST', body: query });

export async function checkSchedule(draft) {
  if (!sharedMode) return { connected: false, conflicts: [], events: [] };
  return call('check-schedule', { method: 'POST', body: draft });
}

export class ScheduleConflict extends Error {
  constructor(draft, result) {
    const conflict = result.conflicts[0];
    const event = conflict.events?.[0];
    super(event ? `请避开 ${event.start_time}–${event.end_time}「${event.title || '有事'}」，再调整这份安排。` : conflict.error);
    this.code = 'schedule_conflict';
    this.outcome = {
      ok: false, retryable: true, code: this.code, error: this.message, date: draft.date,
      busy_times: result.events.filter(event => !event.cancelled).map(({ date, title, start_time, end_time }) => ({ date, title, start_time, end_time })),
      conflicts: result.conflicts.map(({ index, error }) => ({ index, error })),
      instruction: '默认保留课表，只重排空闲时段。只有用户明确要求在占用期间穿插任务、覆盖时段或保留既有重叠安排时，才带 overlap_reason 原因重新调用 propose_schedule，由用户确认；不能擅自改删课表。',
    };
  }
}

export async function ensureScheduleAvailable(draft) {
  const result = await checkSchedule(draft);
  if (result.conflicts.length && !(draft.overlap_reason?.trim() && result.overlap_approval)) throw new ScheduleConflict(draft, result);
  return result;
}

/** 只采纳当前日期最后一次读取的结果。课表更新与事线的修订号独立。 */
export function watchCalendar({ signal, date, loading, ready, failed, paused = () => false }) {
  let ticket = 0;
  async function refresh() {
    if (signal.aborted || !sharedMode) return;
    const selected = date();
    const current = ++ticket;
    const active = () => !signal.aborted && current === ticket && selected === date();
    loading?.();
    try {
      const result = await readTimetable({ start: selected, end: selected });
      if (active()) ready(result.events);
    } catch (error) {
      if (active()) failed(error, refresh);
    }
  }
  const resume = () => { if (document.visibilityState !== 'hidden' && !paused()) refresh(); };
  window.addEventListener('focus', resume, { signal });
  window.addEventListener('pageshow', resume, { signal });
  document.addEventListener('visibilitychange', resume, { signal });
  return refresh;
}
