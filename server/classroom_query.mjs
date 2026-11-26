/** Query with the study site's deployed engine, so both platforms use the same rules. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function queryClassrooms(site, data, input, now) {
  const moduleAt = (name) => import(pathToFileURL(resolve(site, name)).href);
  const [engine, seats, floors] = await Promise.all(['engine.mjs', 'capacity.mjs', 'floors.mjs'].map(moduleAt));
  const { minute, clock, roomsFor, covers, currentStatus } = engine;
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  const keys = ['date', 'start_time', 'end_time', 'buildings', 'floor', 'min_seats', 'max_seats', 'offset', 'limit'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) fail('教室查询参数不正确。');
  const date = input.date ?? now.date, start = input.start_time ?? now.time, end = input.end_time ?? null;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) fail('请填写有效的查询日期。');
  if (typeof start !== 'string' || end !== null && typeof end !== 'string') fail('请使用 HH:mm 填写查询时间。');
  let from, to;
  try { from = minute(start); to = end === null ? null : minute(end); }
  catch { fail('请使用有效的 HH:mm 时间。'); }
  if (from >= 1440 || to !== null && to <= from) fail('结束时间须晚于开始时间，暂不支持跨天查询。');
  const capacity = seats.capacityRange(input.min_seats, input.max_seats);
  if (capacity.error || ['min_seats', 'max_seats'].some(key => input[key] !== undefined && !Number.isSafeInteger(input[key]))) fail(capacity.error || '座位数请填写正整数。');
  const offset = input.offset ?? 0, limit = input.limit ?? 10;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) fail('查询数量须为 1–20，偏移量须为非负整数。');
  const { snapshot, config } = data;
  const known = Object.keys(config.buildings), buildings = input.buildings ?? [];
  if (!Array.isArray(buildings) || buildings.length > known.length || buildings.some(name => !known.includes(name))) fail('请使用已支持的教学楼名称。');
  if (input.floor !== undefined && (typeof input.floor !== 'string' || !/^(?:[1-9]\d?|unknown)$/.test(input.floor))) fail('请用楼层数字查询，例如 1；楼层未知用 unknown。');
  if (snapshot.errors?.length || !snapshot.queries?.length || !snapshot.periods?.length) fail('空闲教室数据暂不可用，请稍后重试。', 503);
  // A partially collected date must never be mistaken for a date with free rooms.
  const availableDates = [...new Set(snapshot.queries.map(query => query.date))].filter(day =>
    known.every(building => snapshot.queries.some(query => query.date === day && query.building === building && query.rows?.length))).sort();
  const fetched = new Date(snapshot.fetched_at);
  const stale = !Number.isFinite(fetched.getTime()) || new Date(now.iso) - fetched > 86400000;
  const base = { date, start_time: start, end_time: end, buildings, floor: input.floor ?? null,
    min_seats: capacity.min, max_seats: capacity.max, available_dates: availableDates,
    fetched_at: snapshot.fetched_at, stale, basis: '按已同步课表和楼宇开放时间推算', source: '去哪儿自习' };
  if (!availableDates.includes(date)) return { ...base, data_available: false,
    message: '这一天暂无完整教室课表，无法判断空闲情况。', total: null, rooms: [], next_offset: null };
  const scoped = roomsFor(snapshot, config, date, true).filter(room =>
    (!buildings.length || buildings.includes(room.building)) && seats.matchesCapacity(room, capacity)
    && (!input.floor || floors.floorInfo(room, config).key === input.floor));
  const available = scoped.filter(room => to === null ? currentStatus(room, snapshot.periods, from).kind === 'free' : covers(room, from, to));
  const records = available.map(room => {
    const window = room.windows.find(([a, b]) => a <= from && b > from && (to === null || b >= to));
    const floor = floors.floorInfo(room, config);
    return { building: room.building, room: room.room, capacity: seats.roomCapacity(room),
      floor: floor.key, floor_inferred: floor.inferred, free_from: clock(window[0]), free_until: clock(window[1]) };
  }).sort((a, b) => b.free_until.localeCompare(a.free_until) || known.indexOf(a.building) - known.indexOf(b.building) || a.room.localeCompare(b.room, 'zh-CN', { numeric: true }));
  return { ...base, data_available: true, total: records.length, checked_rooms: scoped.length,
    rooms: records.slice(offset, offset + limit), next_offset: offset + limit < records.length ? offset + limit : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    const { data, query, now } = JSON.parse(raw);
    process.stdout.write(JSON.stringify({ body: await queryClassrooms(process.argv[2], data, query, now), status: 200 }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ status: error.status || 503,
      body: { error: error.status ? error.message : '空闲教室查询暂不可用，请稍后重试。' } }));
  }
}
