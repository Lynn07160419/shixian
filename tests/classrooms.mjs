import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryClassrooms } from '../server/classroom_query.mjs';

const site = process.env.SHIXIAN_STUDY_SITE;
const check = (name, run) => test(name, { skip: !site && 'Set SHIXIAN_STUDY_SITE to use the real study engine' }, run);
const day = '2030-02-04';
const now = { date: day, time: '09:30', iso: day + 'T09:30:00+08:00' };
const row = (room, cap, occupied = []) => ({ room, cap, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['c' + (i + 1), occupied.includes(i + 1) ? '占用' : ''])) });
const fixture = () => ({
  config: { buildings: { '一教': { open: '07:00', close: '22:30' }, '二教': { open: '07:30', close: '22:00' } }, overrides: [] },
  snapshot: { fetched_at: day + 'T08:00:00+08:00', errors: [],
    periods: Array.from({ length: 12 }, (_, i) => ({ period: i + 1, start: `${String(8 + i).padStart(2, '0')}:00`, end: `${String(8 + i).padStart(2, '0')}:50` })),
    queries: [{ date: day, building: '一教', rows: [row('101', '30', [2, 3]), row('102', '60'), row('201', '0')] },
      { date: day, building: '二教', rows: [row('301', '60'), row('302', '120', [4])] }] },
});
const query = (args = {}, data = fixture(), clock = now) => queryClassrooms(site, data, args, clock);

check('当前时点只返回空闲教室，并按闭楼时间裁剪', async () => {
  const data = await query();
  assert.equal(data.data_available, true);
  assert.equal(data.total, 4);
  assert(!data.rooms.some(r => r.room === '101'));
  assert.equal(data.rooms.find(r => r.room === '102').free_until, '22:30');
  assert.equal(data.rooms.find(r => r.room === '301').free_until, '22:00');
});
check('时段查询与源平台引擎的全程覆盖规则一致，课间和端点正确', async () => {
  const bridge = await query({ start_time: '09:50', end_time: '10:00' });
  assert(!bridge.rooms.some(r => r.room === '101'), '连续课程的短课间不能推荐');
  const boundary = await query({ start_time: '10:50', end_time: '11:00' });
  assert(boundary.rooms.some(r => r.room === '101'), '课程结束后可以使用');
  const crossing = await query({ start_time: '10:30', end_time: '12:00' });
  assert(!crossing.rooms.some(r => ['101', '302'].includes(r.room)));
});
check('楼栋、楼层与座位区间同时生效，未知容量排除', async () => {
  const data = await query({ buildings: ['一教'], floor: '1', min_seats: 30, max_seats: 60, start_time: '12:00', end_time: '13:00' });
  assert.deepEqual(data.rooms.map(r => r.room).sort(), ['101', '102']);
  assert(data.rooms.every(r => r.floor_inferred));
  assert(!(await query({ min_seats: 1 })).rooms.some(r => r.room === '201'));
});
check('分页给出准确总数和偏移量，不遗漏教室', async () => {
  const first = await query({ limit: 2 });
  const second = await query({ limit: 2, offset: first.next_offset });
  assert.equal(first.total, 4); assert.equal(first.next_offset, 2); assert.equal(second.next_offset, null);
  assert.equal(new Set([...first.rooms, ...second.rooms].map(r => r.building + r.room)).size, 4);
});
check('未覆盖的日期和不完整日期不解释为没有空闲教室', async () => {
  const future = await query({ date: '2030-02-05' });
  assert.equal(future.data_available, false); assert.equal(future.total, null);
  assert.deepEqual(future.available_dates, [day]);
  const partial = fixture(); partial.snapshot.queries.pop();
  assert.equal((await query({}, partial)).data_available, false);
});
check('封楼、闭楼和零匹配保留准确的有数据状态', async () => {
  const data = fixture(); data.config.overrides = [{ buildings: ['一教'], start_date: day, end_date: day, hours: null }];
  const closed = await query({ buildings: ['一教'] }, data);
  assert.equal(closed.data_available, true); assert.equal(closed.total, 0);
  assert.equal((await query({ start_time: '23:00' })).total, 0);
});
check('查询输入验证拒绝无效日期、跨天、未知楼栋和错误容量', async () => {
  for (const args of [{ date: '2030-02-30' }, { start_time: '25:00' }, { start_time: '23:00', end_time: '01:00' },
    { buildings: ['虚构楼'] }, { min_seats: 80, max_seats: 10 }, { min_seats: '30' }, { limit: 999 }, { floor: '<tag>' }, { url: 'http://example.test' }]) {
    await assert.rejects(query(args), undefined, JSON.stringify(args));
  }
});
check('数据过期会标记，查询不会改动源快照', async () => {
  const data = fixture(), before = JSON.stringify(data);
  const result = await query({}, data, { ...now, iso: '2030-02-06T00:00:00+08:00' });
  assert.equal(result.stale, true); assert.equal(JSON.stringify(data), before);
});
