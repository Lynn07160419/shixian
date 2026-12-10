import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusSegments, dailyScheduleRows, prepareScheduleDraft, validateSchedule, cancelledLabel } from '../src/schedule-data.js';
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
test('全天表合并原课程和值班：带节奏的任务是一行一个勾选框，分段挂在下面，原始数据不被改写', () => {
  const events=[{date:plan.date,title:'课程',start_time:'10:10',end_time:'12:00'},
    {date:plan.date,title:'值班',start_time:'13:00',end_time:'14:50'}];
  const linked={...plan,items:[{...item,thread_id:7,todo_id:9}]};
  const before=JSON.stringify({linked,events});
  const rows=dailyScheduleRows(linked,events);
  assert.equal(rows.length,3);assert.equal(rows.filter(row=>row.fixed).length,2);
  const task=rows.find(row=>!row.fixed);
  assert.ok(task.checkable&&task.nested&&task.index===0&&task.thread_id===7&&task.todo_id===9);
  assert.deepEqual(task.segments.map(row=>[row.time,row.kind,row.minutes]),[
    ['13:00–13:25','focus',25],['13:25–13:30','break',5],['13:30–13:55','focus',25],['13:55–14:00','break',5],['14:00–14:10','focus',10]]);
  // 分段只是时间说明：不带关联编号、不能单独勾选。
  assert.ok(task.segments.every(row=>Object.keys(row).sort().join()==='end,kind,minutes,start,time'));
  assert.equal(JSON.stringify({linked,events}),before);
});
test('标了停课的课照常列出但不占用：时间段里的任务不算嵌在课里', () => {
  const events=[{date:plan.date,title:'样例课程（停课）',start_time:'15:10',end_time:'18:00',cancelled:true}];
  const rows=dailyScheduleRows({...plan,items:[{time:'15:10–16:00',text:'写 PPT',done:false}]},events);
  assert.deepEqual(rows.map(row=>[row.time,!!row.fixed,!!row.cancelled,!!row.nested]),[
    ['15:10–18:00',true,true,false],['15:10–16:00',false,false,false]]);
  assert.deepEqual(cancelledLabel('样例课程（停课）'),{name:'样例课程',tag:'停课'});
  assert.deepEqual(cancelledLabel('组会 (已取消)'),{name:'组会',tag:'已取消'});
  assert.deepEqual(cancelledLabel('停课：样例课程'),{name:'样例课程',tag:'停课'});
  assert.deepEqual(cancelledLabel('样例课程 停课'),{name:'样例课程',tag:'停课'});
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
test('课表地点「待定」只是占位，安排表不显示；真实地点照常显示',()=>{
  const rows=dailyScheduleRows({...plan,items:[]},[
    {date:plan.date,title:'面试',start_time:'14:30',end_time:'16:00',place:'待定'},
    {date:plan.date,title:'慈善',start_time:'10:10',end_time:'12:00',building:'地学',room:'206',place:'地学'},
    {date:plan.date,title:'讲座',start_time:'19:00',end_time:'20:00',place:'线上'}]);
  assert.deepEqual(rows.map(row=>[row.text,row.place]),[['慈善','地学 206'],['面试',''],['讲座','线上']]);
});
