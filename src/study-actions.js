import { readTimetable, createCourse, changeCourse, deleteCourse, queryClassrooms } from './study.js';
import { confirmDialog } from './ui.js';

export async function executeStudyTool(name, args) {
  if (name === 'query_classrooms') return { ok: true, ...await queryClassrooms(args) };
  const success = (summary, result) => ({ ok: true, modified: true, summary, path: '/timetable', result });
  if (name === 'get_timetable') {
    const data = await readTimetable({ start: args.start, end: args.end });
    if (!data.connected) throw new Error('尚未连接自习课表，不能确认上课或有事时间。');
    const query = args.query?.toLowerCase();
    const filter = (rows) => query ? rows.filter((row) => [row.title, row.place, row.room].some((text) => text?.toLowerCase().includes(query))) : rows;
    const courses = filter(data.courses), events = filter(data.events);
    const offset = args.offset || 0, limit = args.limit || 50;
    return { ok: true, connected: true, start: data.start, end: data.end, revision: data.revision,
      course_count: courses.length, event_count: events.length,
      courses: courses.slice(offset, offset + limit), events: events.slice(offset, offset + limit),
      next_offset: Math.max(courses.length, events.length) > offset + limit ? offset + limit : null };
  }
  if (name === 'create_course') {
    const course = args.course;
    return success(`已添加课表「${course.title}」${dayLabel(course.start_date)}${course.start_time}–${course.end_time}`, await createCourse(course));
  }
  const calendar = await readTimetable();
  const current = calendar.courses.find((course) => course.id === args.id);
  if (!current) throw new Error('这条课表已不存在，请重新查询。');
  if (current.version !== args.version) throw new Error('这条课表刚在另一边修改，请重新读取后再操作。');
  const title = current.title || '有事';
  // 只动某一次（或这次及以后）时，必须说清是哪一天，而且那天确实有这一次；不然可能删到别的日期。
  let occurrence = null;
  if (args.scope !== 'all') {
    const day = args.original_date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) {
      throw new Error('只改或只删某一次时，请用 original_date 写明是哪一天的那一次；不确定就先用 get_timetable 查看课表。');
    }
    const around = await readTimetable({ start: shiftDay(day, -7), end: shiftDay(day, 7) });
    const sameDay = around.events.filter((event) => (event.original_date || event.date) === day);
    const own = sameDay.filter((event) => event.id === args.id || event.course_id === args.id);
    occurrence = (own.length ? own : sameDay.filter((event) => (event.title || '有事') === title))[0] || null;
    if (!occurrence) throw new Error(`「${title}」在 ${dayLabel(day)} 没有这一次。请先用 get_timetable 查看那天的课表，再按实际日期操作。`);
  }
  const when = args.scope === 'all' ? '整个系列'
    : `${dayLabel(args.original_date)}${occurrence.start_time}–${occurrence.end_time}${args.scope === 'future' ? ' 这次及以后' : ' 这一次'}`;
  const body = { version: args.version, scope: args.scope, original_date: args.original_date };
  if (name === 'update_course') {
    const { id, version, before_date, ...original } = current;
    body.course = { ...original, ...args.patch };
    if (args.patch.recurrence) body.course.recurrence = { ...original.recurrence, ...args.patch.recurrence };
    if (args.scope === 'one' || args.scope === 'future') body.course.start_date = args.patch.start_date || args.original_date;
    if (args.scope === 'one') body.course.recurrence = { freq: 'none' };
    return success(`已修改课表「${title}」${when}`, await changeCourse(args.id, body));
  }
  const removed = await confirmDialog({ title: `删除「${title}」？`,
    message: args.scope === 'all' ? '删除整个系列：所有日期的这一项都会删掉。去哪儿自习和事线会一起更新。'
      : `删除${when}。去哪儿自习和事线会一起更新。`,
    confirmText: '删除', danger: true,
    onConfirm: () => deleteCourse(args.id, body) });
  return removed ? success(`已删除课表「${title}」${when}`, { id: args.id, scope: args.scope, original_date: args.original_date })
    : { ok: false, cancelled: true, summary: '已取消，课表保留。' };
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function shiftDay(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
/** 「12月10日（周四）」：课表操作的提示要写明是哪一天，不然看不出删的是哪一次。 */
export function dayLabel(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return `${m}月${d}日（${WEEK[new Date(y, m - 1, d).getDay()]}）`;
}
