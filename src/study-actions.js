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
  if (name === 'create_course') return success(`已添加课表「${args.course.title}」`, await createCourse(args.course));
  const calendar = await readTimetable();
  const current = calendar.courses.find((course) => course.id === args.id);
  if (!current) throw new Error('这条课表已不存在，请重新查询。');
  if (current.version !== args.version) throw new Error('这条课表刚在另一边修改，请重新读取后再操作。');
  const body = { version: args.version, scope: args.scope, original_date: args.original_date };
  if (name === 'update_course') {
    const { id, version, before_date, ...original } = current;
    body.course = { ...original, ...args.patch };
    if (args.patch.recurrence) body.course.recurrence = { ...original.recurrence, ...args.patch.recurrence };
    if (args.scope === 'one' || args.scope === 'future') body.course.start_date = args.patch.start_date || args.original_date;
    if (args.scope === 'one') body.course.recurrence = { freq: 'none' };
    return success(`已修改课表「${body.course.title}」`, await changeCourse(args.id, body));
  }
  const scope = { one: `${args.original_date} 这一次`, future: `${args.original_date} 这次及以后`, all: '整个系列' }[args.scope];
  const removed = await confirmDialog({ title: `删除「${current.title || '有事'}」？`,
    message: `删除范围：${scope}。去哪儿自习和事线会一起更新。`, confirmText: '删除', danger: true,
    onConfirm: () => deleteCourse(args.id, body) });
  return removed ? success(`已删除课表「${current.title || '有事'}」`, { id: args.id, scope: args.scope })
    : { ok: false, cancelled: true, summary: '已取消，课表保留。' };
}
