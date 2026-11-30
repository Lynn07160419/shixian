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
  if (!Array.isArray(items) || !items.length || items.length > 100) throw new Error('安排表需要包含 1 至 100 项安排。');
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
  }
}
