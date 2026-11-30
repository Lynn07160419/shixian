import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusSegments, dailyScheduleRows, prepareScheduleDraft, validateSchedule } from '../src/schedule-data.js';
const item = { time: '13:00–14:10', text: '刷词', done: false, focus: { work_minutes: 60, session_minutes: 25, break_minutes: 5 } };
const plan = { date: '2030-02-04', title: '全天安排', items: [item] };
test('净学习60分钟精确分成25+25+10，两次休息共10分钟', () => {
  const segments = focusSegments(item);
  assert.deepEqual(segments.map(row => [row.start, row.end, row.kind]), [
    [780,805,'focus'],[805,810,'break'],[810,835,'focus'],[835,840,'break'],[840,850,'focus'],
  ]);
  assert.equal(segments.filter(row => row.kind === 'focus').reduce((sum,row) => sum+row.end-row.start,0),60);
});
test('不够70分钟的时段会被拦住，不能把休息算进净学习', () => {
  assert.throws(() => focusSegments({ ...item, time: '13:00–14:00' }), /至少需要 70 分钟/);
  const segments=focusSegments({ ...item, time:'13:00–14:40' });
  assert.deepEqual(segments.at(-1),{start:850,end:880,kind:'buffer'});
});
test('全天表合并原课程和值班，学习段嵌入值班，原始数据不被改写', () => {
  const events=[{date:plan.date,title:'课程',start_time:'10:10',end_time:'12:00'},
    {date:plan.date,title:'值班',start_time:'13:00',end_time:'14:50'}];
  const before=JSON.stringify({plan,events});
  const rows=dailyScheduleRows(plan,events);
  assert.equal(rows.length,7);assert.equal(rows.filter(row=>row.fixed).length,2);
  assert.equal(rows.filter(row=>row.nested).length,5);
  assert.equal(rows.filter(row=>row.checkable).length,1);
  assert.equal(JSON.stringify({plan,events}),before);
});
test('手写错误分段进入可重试校正，旧记录仍能正常读取', () => {
  const legacy={...item,focus:undefined,text:'刷词净60分钟：13:00–13:25、13:30–13:55、14:00–14:25、14:30–14:40'};
  validateSchedule({...plan,items:[legacy]});
  assert.throws(()=>prepareScheduleDraft({...plan,items:[legacy]}),error=>error.code==='schedule_plan'&&error.outcome.retryable);
});
test('只展示已有课程的全天表可以没有自主任务',()=>{
  validateSchedule({...plan,items:[]});
  assert.equal(dailyScheduleRows({...plan,items:[]},[{date:plan.date,title:'课程',start_time:'10:10',end_time:'12:00'}]).length,1);
});
test('自主任务之间不能靠允许与值班重叠来互相挤占时间',()=>{
  assert.throws(()=>prepareScheduleDraft({...plan,overlap_reason:'值班时学习',items:[item,{time:'13:30–14:00',text:'午饭'}]}),error=>error.code==='schedule_plan');
});
