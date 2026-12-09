import * as repo from '../src/repo.js';
import { chat, sendChat, continueChat, newChat } from '../src/assistant.js';
import { render, destroy } from '../src/pages/assistant.js';
import { closeSheets } from '../src/ui.js';

if (location.port !== '5189') throw new Error('仅允许在独立回归测试站运行。');
const nativeFetch = window.fetch.bind(window);
const tools = await (await nativeFetch('../server/assistant-tools.json')).json();
const assert = (value, message = '断言失败') => { if (!value) throw new Error(message); };
const wait = async check => { for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(r => setTimeout(r, 15)); } throw new Error('等待超时'); };
const results = [], date = '2030-02-04';
const events = [{ date, title: '测试课程', start_time: '10:10', end_time: '12:00' }, { date, title: '测试值班', start_time: '13:00', end_time: '14:50' }];
const snapshot = { app: 'shixian', version: 2, threads: [], entries: [], links: [], todos: [], attachments: [], schedules: [], sequences: {} };
let revision = 0, mode = '', posts = [], checks = 0, writes = 0;
const plan = (time = '12:00–13:00', text = '测试任务') => ({ date, title: '全天安排', items: [{ time, text }] });
const focusPlan = end => ({ ...plan('13:00–' + end, '刷词'), overlap_reason: '用户要求值班期间刷词',
  items: [{ time: '13:00–' + end, text: '刷词', focus: { work_minutes: 60, session_minutes: 25, break_minutes: 5 } }] });
const reply = message => new Response(JSON.stringify({ message: { role: 'assistant', ...message }, revision }) + '\n');
const proposed = draft => reply({ content: '', tool_calls: [{ id: 'plan-' + posts.length, type: 'function', function: { name: 'propose_schedule', arguments: JSON.stringify(draft) } }] });

window.fetch = async (resource, options = {}) => {
  const path = new URL(resource, location.href).pathname, method = options.method || 'GET';
  if (!path.startsWith('/api/shixian/')) return nativeFetch(resource, options);
  if (path.endsWith('/snapshot')) {
    if (method === 'PATCH' && ['save', 'overlap-save', 'overlap-race'].includes(mode)) {
      const body = JSON.parse(options.body);
      assert(Object.keys(body.changes).every(key => key === 'schedules'), '改动了样例以外的表');
      snapshot.schedules = body.changes.schedules.put; writes++; revision++;
      return Response.json({ revision });
    }
    assert(method === 'GET', '不允许写入样例以外的记录');
    return Response.json({ snapshot, revision });
  }
  if (path.endsWith('/assistant')) {
    if (method === 'GET') return Response.json({ configured: true, tools });
    const body = JSON.parse(options.body); posts.push(body);
    const index = posts.length;
    if (mode.startsWith('rooms')) {
      if (index === 1) return reply({ content: '', tool_calls: [{ id: 'rooms-query', type: 'function', function: {
        name: 'query_classrooms', arguments: JSON.stringify({ date, start_time: '14:50', end_time: '15:10', buildings: ['二教'], min_seats: 30 }),
      } }] });
      const result = JSON.parse(body.messages.at(-1).content);
      assert(result.ok && result.data_available === (mode === 'rooms'));
      return reply({ content: mode === 'rooms' ? '二教301在这段时间可用。' : '这一天暂无完整教室数据。' });
    }
    if (mode === 'raw') return reply({ content: '<tool_calls:broken><arg_value:broken>private</arg_value:broken></tool_calls:broken>' });
    if (mode === 'legacy') return reply({ content: '已重新读取当前记录。' });
    if (mode === 'bounded' && index <= 3) return proposed(plan('10:30–11:30'));
    if (mode === 'blocked' && index === 2) return reply({ content: '', tool_calls: [{ id: 'blocked-delete', type: 'function', function: { name: 'delete_course', arguments: JSON.stringify({ id: 'a'.repeat(32), version: 1, scope: 'all' }) } }] });
    if (mode === 'recover' || mode === 'blocked') {
      if (index === 1) return proposed(plan('10:30–11:30'));
      if (mode === 'recover' && index === 2) return proposed(plan());
    }
    if (mode === 'focus-null' && index === 1) return proposed({ date, title: '全天安排', items: [
      { time: '15:00–16:10', text: '复盘错题', focus: { work_minutes: 60, session_minutes: 25, break_minutes: 5 } },
      { time: '16:20–16:50', text: '学习部署术语', focus: null, thread_id: null, todo_id: null },
    ] });
    if (mode === 'focus-text' && index === 1) return proposed({ date, title: '全天安排', items: [
      { time: '15:00–16:10', text: '复盘错题', focus: JSON.stringify({ work_minutes: 60, session_minutes: 25, break_minutes: 5 }) },
    ] });
    if (mode === 'format-retry') {
      if (index === 1) return proposed({ date, title: '全天安排', items: [{ time: '15:00–16:10', text: '复盘错题', focus: '60分钟' }] });
      if (index === 2) {
        const result = JSON.parse(body.messages.at(-1).content);
        assert(result.retryable && result.code === 'schedule_format' && result.instruction.includes('不写 null'), '格式错误没有交回模型修正');
        return proposed({ date, title: '全天安排', items: [{ time: '15:00–16:10', text: '复盘错题', focus: { work_minutes: 60, session_minutes: 25, break_minutes: 5 } }] });
      }
    }
    if (mode === 'focus-retry') {
      if (index === 1) return proposed(focusPlan('14:00'));
      if (index === 2) return proposed(focusPlan('14:10'));
    }
    if (mode === 'edit' && body.messages.at(-1).role === 'user') {
      const turn = body.messages.filter(row => row.role === 'user').length;
      return proposed(plan(turn === 1 ? '12:00–13:00' : '12:15–13:00', turn === 1 ? '旧任务' : '新任务'));
    }
    if (['focus', 'overlap-save', 'overlap-race'].includes(mode) && index === 1) return proposed(focusPlan('14:10'));
    if (['inline', 'save'].includes(mode) && index === 1) return proposed(plan());
    return reply({ content: '已更新这张表。' });
  }
  if (path.endsWith('/study/check-schedule')) {
    checks++;
    const draft = JSON.parse(options.body);
    const overlapping = draft.items[0]?.time.startsWith('13:00');
    const conflict = overlapping || draft.items[0]?.time === '10:30–11:30';
    const changed = mode === 'overlap-race' && checks >= 2;
    const busy = changed ? [events[0], { ...events[1], title: '刚更新的值班' }] : events;
    return Response.json({ connected: true, events: busy,
      conflicts: conflict ? [{ index: 0, error: '时间冲突', events: [busy[overlapping ? 1 : 0]] }] : [],
      overlap_approval: overlapping && draft.overlap_reason ? (changed ? 'b' : 'a').repeat(64) : null });
  }
  if (path.endsWith('/study/classrooms')) {
    const args = JSON.parse(options.body);
    assert(args.start_time === '14:50' && args.end_time === '15:10' && args.min_seats === 30 && args.buildings[0] === '二教');
    return Response.json(mode === 'rooms' ? { data_available: true, total: 1, rooms: [{ building: '二教', room: '301' }] }
      : { data_available: false, total: null, rooms: [] });
  }
  throw new Error('未允许的测试接口：' + path);
};

async function test(name, scenario, run) {
  const line = document.createElement('li'); document.getElementById('results').append(line);
  try {
    destroy(); closeSheets(); newChat(); mode = scenario; posts = []; checks = 0; writes = 0; snapshot.schedules = []; revision++;
    await repo.load(); document.getElementById('app').replaceChildren(await render());
    await wait(() => chat.config?.configured);
    await run();
    assert(!document.querySelector('.sheet'), '安排仍弹出阻断对话的弹窗');
    assert(writes === (['save', 'overlap-save', 'overlap-race'].includes(mode) ? 1 : 0), '产生了非预期写入');
    results.push(true); line.textContent = '通过 · ' + name;
  } catch (error) { results.push(false); line.textContent = '失败 · ' + name + '：' + error.message; line.className = 'fail'; }
}
const card = () => document.querySelector('.schedule-draft');
const save = () => card().querySelector('button').click();

await test('安排直接留在对话中，不等待确认就能继续聊天', 'inline', async () => {
  await sendChat('给我一张全天表'); await wait(() => !!card());
  assert(!chat.busy && writes === 0 && posts.length === 2);
  assert(card().textContent.includes('测试课程') && card().textContent.includes('测试值班'));
});
await test('后续修改更新同一张表，不重复堆叠旧草案', 'edit', async () => {
  await sendChat('先排旧任务'); await sendChat('改成新任务');
  await wait(() => card()?.textContent.includes('新任务'));
  assert(document.querySelectorAll('.schedule-draft').length === 1 && !card().textContent.includes('旧任务'));
});
await test('60分钟净学习与两次5分钟休息由程序精确拆分', 'focus', async () => {
  await sendChat('值班时净学60分钟，每25分钟休5分钟'); await wait(() => !!card());
  const rows = [...card().querySelectorAll('tbody tr')];
  // 一条任务一行：分段是任务名下的节奏小字，不另起行、不另成链接。
  const task = rows.filter(row => row.textContent.includes('刷词'));
  assert(task.length === 1);
  const rhythm = [...task[0].querySelectorAll('.schedule-rhythm li')];
  assert(rhythm.map(row => row.dataset.kind).join() === 'focus,break,focus,break,focus');
  assert(rhythm.filter(row => row.textContent.includes('休息 5 分钟')).length === 2 && !task[0].querySelector('.schedule-rhythm a'));
  assert(card().textContent.includes('14:00–14:10') && !card().textContent.includes('14:30–14:40'));
  assert(rows.filter(row => row.dataset.fixed === 'true').length === 2);
});
await test('时段容不下净学习与休息时自动修正，不给出错误时长', 'focus-retry', async () => {
  await sendChat('净学60分钟，每25分钟休5分钟'); await wait(() => !!card());
  assert(posts.length === 3 && JSON.parse(posts[1].messages.at(-1).content).code === 'schedule_plan');
  assert(card().textContent.includes('14:00–14:10'));
});
await test('普通冲突自动避让，成功后立即给出表格', 'recover', async () => {
  await sendChat('排一张全天表'); await wait(() => !!card());
  assert(posts.length === 3 && !posts[1].final_only && !chat.error);
  assert(card().textContent.includes('12:00–13:00'));
});
await test('反复冲突有重试上限，不无限生成', 'bounded', async () => {
  await sendChat('排一张表');
  assert(posts.length === 4 && posts.at(-1).final_only && !card());
});
await test('自动调整仍不能删课表来消除冲突', 'blocked', async () => {
  await sendChat('排一张表'); assert(posts.length === 3 && posts.at(-1).final_only && !card());
});
await test('满意后再保存，固定课表只展示、不重复写入', 'save', async () => {
  await sendChat('安排今天'); await wait(() => !!card() && !card().querySelector('button').disabled);
  save(); await wait(() => card()?.dataset.saved === 'true');
  assert(snapshot.schedules[0].items.length === 1 && card().textContent.includes('已保存'));
});
await test('指定重叠与学习节奏可保存并保持原课表', 'overlap-save', async () => {
  await sendChat('明确在值班中刷词'); await wait(() => !!card() && !card().querySelector('button').disabled);
  save(); await wait(() => card()?.dataset.saved === 'true');
  const item = snapshot.schedules[0];
  assert(item.overlap_approval === 'a'.repeat(64) && item.items[0].focus.work_minutes === 60);
});
await test('保存前课表变化会更新这张表并要求再核对一次', 'overlap-race', async () => {
  await sendChat('值班期间刷词'); await wait(() => !!card() && !card().querySelector('button').disabled);
  save(); await wait(() => card()?.querySelector('.form-error').textContent.includes('课表刚有变化'));
  assert(writes === 0 && card().textContent.includes('刚更新的值班'));
  save(); await wait(() => card()?.dataset.saved === 'true');
  assert(snapshot.schedules[0].overlap_approval === 'b'.repeat(64));
});
await test('旧回复异常仍可继续，不暴露内部指令', 'legacy', async () => {
  chat.messages = [{ role: 'user', content: '安排一张表' }, { role: 'assistant', content: '<tool_calls:broken>private</tool_calls:broken>' }];
  await continueChat(); assert(!chat.error && posts[0].messages.at(-1).role === 'user');
});
await test('异常正文不会执行，也不会显示给用户', 'raw', async () => {
  await sendChat('排一张表'); assert(chat.error.includes('没有生成完成') && chat.messages.length === 1);
});
await test('聊天仍可按日期时段楼栋和容量查询教室', 'rooms', async () => {
  await sendChat('查二教空闲教室'); assert(posts.length === 2 && !chat.error);
  await wait(() => document.querySelector('.assistant-log').textContent.includes('二教301'));
});
await test('聊天仍区分没有教室数据和没有空闲教室', 'rooms-missing', async () => {
  await sendChat('查未覆盖日期'); assert(posts.length === 2 && !chat.error);
  await wait(() => document.querySelector('.assistant-log').textContent.includes('暂无完整教室数据'));
});
await test('非学习条目把 focus 写成 null 也能生成安排', 'focus-null', async () => {
  await sendChat('排一下下午'); await wait(() => !!card());
  assert(!chat.error, chat.error); assert(card().textContent.includes('学习部署术语') && card().textContent.includes('复盘错题'));
  const draft = JSON.parse(posts[1].messages.find(row => row.role === 'tool').content);
  assert(draft.ok, '安排没有生成');
});
await test('focus 被包成一段文字时按原意解开', 'focus-text', async () => {
  await sendChat('排一下下午'); await wait(() => !!card());
  assert(!chat.error, chat.error); assert(card().textContent.includes('复盘错题'));
});
await test('安排格式不对时交回模型改正，不停在「格式不正确」', 'format-retry', async () => {
  await sendChat('排一下下午'); await wait(() => !!card());
  assert(!chat.error, chat.error); assert(posts.length === 3, '应为：错误一次、改正一次、最后答复');
  assert(!document.querySelector('#app').textContent.includes('格式不正确'), '界面仍显示内部格式错误');
});
destroy();
const passed = results.filter(Boolean).length, summary = document.getElementById('summary');
summary.textContent = `${passed} / ${results.length} 通过`;
summary.dataset.status = passed === results.length ? 'passed' : 'failed';
