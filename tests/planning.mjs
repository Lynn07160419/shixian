import assert from 'node:assert/strict';
import { test } from 'node:test';
import { weekOf, dayName, freeSlot, remainingGaps, groupTasks, slotConflict, suggestedDay, upcomingDays, validDay } from '../src/planning.js';

test('周一到周日跨年连续，日期快捷键去重', () => {
  assert.deepEqual(weekOf('2027-01-03'), [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  assert.equal(dayName('2027-01-01', '2026-12-30'), '2027 年 1 月 1 日 周五');
  assert.deepEqual(upcomingDays('2027-01-03').map(([, day]) => day), ['2027-01-03', '2027-01-04', '2027-01-05']);
});

test('对话空档扣除跨过当前时刻的已排任务与重叠课程，停课不占用', () => {
  const date = '2030-02-06';
  const rows = [{ date, start_time: '13:00', end_time: '14:10' },
    { date, start_time: '13:40', end_time: '15:00' }, { date, start_time: '15:05', end_time: '15:30', cancelled: true }];
  const schedule = { date, items: [{ time: '11:40–12:20' }, { time: '15:40-16:40' }] };
  assert.deepEqual(remainingGaps(schedule, rows, 720), [[740, 780], [900, 940], [1000, 1440]]);
  assert.equal(remainingGaps({ date, items: [{ time: '傍晚' }] }, rows, 720), null);
  assert.deepEqual(remainingGaps({ date, items: [{ time: '18:00–24:00' }] }, rows, 1090), []);
});

test('只识别开头的明确日期，区分上文、本周和下周', () => {
  const day = '2026-12-30';
  for (const [text, expected] of [
    ['明天交初稿', '2026-12-31'], ['  后天复核', '2027-01-01'], ['大后天', '2027-01-02'],
    ['本周二', '2026-12-29'], ['周二', '2027-01-05'], ['下周日', '2027-01-10'], ['星期天', '2027-01-03'],
    ['1月2号', '2027-01-02'], ['2/29', '2028-02-29'], ['2026-12-03', '2026-12-03'],
    ['2027年2月29日', null], ['2月31日', null], ['讨论明天的分工', null], ['3.14', null], ['12/10/2026', null],
  ]) assert.equal(suggestedDay(text, day), expected, text);
  assert.ok(validDay('2028-02-29'));
  assert.ok(!validDay('2027-02-29'));
});

test('七天从明天算起，已完成按完成时间倒序且不混入逾期', () => {
  const groups = groupTasks([
    { id: 1, due_date: '2030-02-01' }, { id: 2, due_date: '2030-02-04' },
    { id: 3, due_date: '2030-02-11' }, { id: 4, due_date: '2030-02-12' }, { id: 5 },
    { id: 6, done: true, due_date: '2030-02-01', done_at: '2030-02-01' }, { id: 7, done: true, done_at: '2030-02-02' },
  ], '2030-02-04');
  assert.deepEqual(Object.values(groups).map(list => list.map(t => t.id)), [[1], [2], [3], [4], [5], [7, 6]]);
});

test('空档避开课程与已有安排，跳过停课和其他日期，向上对齐十五分钟', () => {
  const date = '2030-02-04';
  const schedule = { date, items: [{ time: '09:30–09:58', text: '样例安排' }] };
  const events = [
    { date, start_time: '08:25', end_time: '09:17' },
    { date, start_time: '10:00', end_time: '11:00', cancelled: true },
    { date: '2030-02-05', start_time: '10:00', end_time: '11:00' },
  ];
  assert.deepEqual(freeSlot(schedule, events, 30, new Date(2030, 1, 4, 7)), ['10:00', '10:30']);
  assert.deepEqual(freeSlot(schedule, events, 15, new Date(2030, 1, 4, 11, 1)), ['11:15', '11:30']);
  assert.deepEqual(freeSlot(schedule, events, 30, new Date(2030, 1, 4, 23, 30)), ['23:30', '24:00']);
  assert.equal(freeSlot(schedule, events, 30, new Date(2030, 1, 4, 23, 31)), null);
});

test('紧挨的时段可用，修改时只排除自己', () => {
  const items = [{ time: '上午' }, { time: '08:30–09:00' }, { time: '10:00–11:00' }];
  assert.equal(slotConflict(items, '09:00–10:00'), null);
  assert.equal(slotConflict(items, '08:59–09:30'), items[1]);
  assert.equal(slotConflict(items, '08:59–10:10', 1), items[2]);
  assert.equal(slotConflict(items, '09:59–10:30', 2), null);
});
