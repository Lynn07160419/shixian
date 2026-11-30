import * as repo from '../src/repo.js';
import { chat, sendChat, continueChat, newChat } from '../src/assistant.js';
import { render, destroy } from '../src/pages/assistant.js';
import { closeSheets } from '../src/ui.js';

if (location.port !== '5189') throw new Error('仅允许在独立回归测试站运行。');
const nativeFetch = window.fetch.bind(window);
const tools = await (await nativeFetch('../server/assistant-tools.json')).json();
const assert = (value, message = '断言失败') => { if (!value) throw new Error(message); };
const wait = async (check) => { for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(r => setTimeout(r, 15)); } throw new Error('等待超时'); };
const results = [];
const date = '2030-02-04';
const busy = { date, title: '测试课程', start_time: '10:10', end_time: '12:00' };
const snapshot = { app: 'shixian', version: 2, threads: [], entries: [], links: [], todos: [], attachments: [], schedules: [], sequences: {} };
let revision = 0, mode = '', posts = [], checks = 0, writes = 0, lookups = [];
const plan = (time) => ({ date, title: '测试安排', items: [{ time, text: '整理测试资料' }] });
const reply = (message) => new Response(JSON.stringify({ message: { role: 'assistant', ...message }, revision }) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
const proposed = (time, id) => reply({ content: '', tool_calls: [{ id: 'plan-' + id, type: 'function', function: { name: 'propose_schedule', arguments: JSON.stringify(plan(time)) } }] });
const cancel = () => [...document.querySelectorAll('.sheet button')].find(button => button.textContent === '再调整').click();
const confirm = () => [...document.querySelectorAll('.sheet button')].find(button => button.textContent === '就按这个安排').click();

window.fetch = async (resource, options = {}) => {
  const path = new URL(resource, location.href).pathname;
  const method = options.method || 'GET';
  if (!path.startsWith('/api/shixian/')) return nativeFetch(resource, options);
  if (path.endsWith('/snapshot')) {
    if (method === 'PATCH' && ['overlap-save', 'overlap-race'].includes(mode)) {
      const body = JSON.parse(options.body), plan = body.changes.schedules.put[0];
      assert(plan.overlap_reason && plan.overlap_approval === (mode === 'overlap-race' ? 'b' : 'a').repeat(64), '没有保存用户确认的重叠信息');
      snapshot.schedules = [plan]; writes++; revision++;
      return Response.json({ revision });
    }
    assert(method === 'GET', '测试不应写入非样例记录');
    return Response.json({ snapshot, revision });
  }
  if (path.endsWith('/assistant')) {
    if (method === 'GET') return Response.json({ configured: true, tools });
    assert(method === 'POST');
    const body = JSON.parse(options.body); posts.push(body);
    const index = posts.length;
    if (mode.startsWith('overlap-')) {
      if (index === 1) return reply({ content: '', tool_calls: [{ id: 'overlap-plan', type: 'function', function: {
        name: 'propose_schedule', arguments: JSON.stringify({ ...plan('10:30–11:30'), overlap_reason: '用户要求在测试值班期间背单词' }),
      } }] });
      return reply({ content: mode === 'overlap-cancel' ? '未保存。' : '已保存指定时段的安排。' });
    }
    if (mode === 'classrooms' || mode === 'classrooms-missing') {
      if (index === 1) return reply({ content: '', tool_calls: [{ id: 'rooms-1', type: 'function', function: {
        name: 'query_classrooms', arguments: JSON.stringify({ date, start_time: '14:00', end_time: '16:00', buildings: ['二教'], min_seats: 30 }),
      } }] });
      assert(!body.final_only, '只读查询不应停止工具能力');
      const result = JSON.parse(body.messages.at(-1).content);
      assert(result.ok && !result.modified, '查询被当成了写操作');
      if (mode === 'classrooms-missing') {
        assert(result.data_available === false && result.total === null);
        return reply({ content: '这一天还没有完整教室数据，暂时无法判断。' });
      }
      assert(result.rooms[0].room === '301' && result.total === 1);
      return reply({ content: '二教 301 在这段时间可用，按课表推算可用至 22:00。' });
    }
    if (mode === 'legacy') return reply({ content: '已经重新查看当前记录，可以继续拟定安排。' });
    if (mode === 'raw') return reply({ content: '<tool_calls:6124c78e><arg_value:6124c78e>private</arg_value:6124c78e></tool_calls:6124c78e>' });
    if (index === 1) return proposed(mode === 'confirmation' || mode === 'cancel' ? '12:00–13:00' : '10:30–11:30', index);
    if (mode === 'bounded' && index <= 3) return proposed('10:30–11:30', index);
    if (mode === 'blocked' && index === 2) return reply({ content: '', tool_calls: [{ id: 'blocked-delete', type: 'function', function: { name: 'delete_course', arguments: JSON.stringify({ id: 'a'.repeat(32), version: 1, scope: 'all' }) } }] });
    if ((mode === 'recover' || mode === 'confirmation') && index === 2) return proposed(mode === 'confirmation' ? '13:00–14:00' : '12:00–13:00', index);
    assert(body.final_only, '取消或停止后仍启用了工具');
    return reply({ content: '这份安排没有保存，可以继续调整。' });
  }
  if (path.endsWith('/study/check-schedule')) {
    checks++;
    const draft = JSON.parse(options.body);
    if (mode.startsWith('overlap-')) {
      const changed = mode === 'overlap-race' && checks >= 2;
      const event = changed ? { ...busy, title: '测试值班刚更新', start_time: '09:30' } : busy;
      return Response.json({ connected: true, events: [event], conflicts: [{ index: 0, error: '时间重叠', events: [event] }], overlap_approval: (changed ? 'b' : 'a').repeat(64) });
    }
    const overlap = mode === 'confirmation' && checks >= 2 ? { ...busy, start_time: '12:00', end_time: '13:00' } : busy;
    const conflict = draft.items[0].time === '10:30–11:30' || mode === 'confirmation' && checks === 2;
    return Response.json({ connected: true, events: [overlap], conflicts: conflict ? [{ index: 0, error: '时间冲突', events: [overlap] }] : [] });
  }
  if (path.endsWith('/study/classrooms')) {
    assert(method === 'POST'); lookups.push(JSON.parse(options.body));
    return Response.json(mode === 'classrooms-missing'
      ? { data_available: false, total: null, rooms: [], available_dates: [] }
      : { data_available: true, total: 1, rooms: [{ building: '二教', room: '301', free_until: '22:00' }], next_offset: null });
  }
  if (method !== 'GET') writes++;
  throw new Error('不允许访问非测试接口：' + path);
};

async function test(name, scenario, run) {
  const line = document.createElement('li'); document.getElementById('results').append(line);
  try {
    destroy(); closeSheets(); newChat(); mode = scenario; posts = []; checks = 0; writes = 0; lookups = []; snapshot.schedules = []; revision++;
    await repo.load();
    document.getElementById('app').replaceChildren(await render());
    await wait(() => chat.config?.configured);
    await run();
    const saved = ['overlap-save', 'overlap-race'].includes(mode);
    assert(writes === (saved ? 1 : 0) && snapshot.schedules.length === (saved ? 1 : 0), '写入了非预期的样例记录');
    results.push(true); line.textContent = '通过 · ' + name;
  } catch (error) { results.push(false); line.textContent = '失败 · ' + name + '：' + error.message; line.className = 'fail'; }
}

await test('课表冲突后保留工具能力，自动生成可确认的新版安排', 'recover', async () => {
  const pending = sendChat('安排一张时间表');
  await wait(() => document.querySelector('.sheet .schedule-table')?.textContent.includes('12:00–13:00'));
  assert(posts.length === 2 && posts[1].final_only === false);
  const conflict = JSON.parse(posts[1].messages.at(-1).content);
  assert(conflict.retryable && conflict.busy_times[0].title === '测试课程');
  assert(!document.querySelector('.assistant-result[data-result="error"]'));
  cancel(); await pending;
  assert(posts[2].final_only && !chat.error);
});

await test('连续冲突只自动重排两次，不陷入循环', 'bounded', async () => {
  await sendChat('安排一张时间表');
  assert(posts.length === 4);
  assert(posts.slice(0, 3).every(post => post.final_only === false) && posts[3].final_only);
  const outcome = JSON.parse(posts[3].messages.at(-1).content);
  assert(outcome.retryable === false && outcome.error.includes('仍有时间冲突'));
});

await test('确认时课表更新会重排，并重新等待用户确认', 'confirmation', async () => {
  const pending = sendChat('安排一张时间表');
  await wait(() => !!document.querySelector('.sheet .schedule-table'));
  confirm();
  await wait(() => document.querySelector('.sheet .schedule-table')?.textContent.includes('13:00–14:00'));
  assert(posts[1].final_only === false);
  assert(JSON.parse(posts[1].messages.at(-1).content).busy_times[0].start_time === '12:00');
  cancel(); await pending;
});

await test('自动重排不能通过删除课表来消除冲突', 'blocked', async () => {
  await sendChat('安排一张时间表');
  assert(posts.length === 3 && posts[2].final_only);
  assert(JSON.parse(posts[2].messages.at(-1).content).error.includes('其他课表和记录没有改动'));
  assert(!document.querySelector('.sheet'));
});

await test('主动取消保持停止，不继续创建另一份预览', 'cancel', async () => {
  const pending = sendChat('安排一张时间表');
  await wait(() => !!document.querySelector('.sheet .schedule-table'));
  cancel(); await pending;
  assert(posts.length === 2 && posts[1].final_only);
});

await test('旧版异常回复隐藏内部指令，继续时保留历史并重新处理', 'legacy', async () => {
  const raw = '<tool_calls:6124c78e><arg_value:6124c78e>private</arg_value:6124c78e></tool_calls:6124c78e>';
  chat.messages = [{ role: 'user', content: '安排一张时间表' }, { role: 'assistant', content: raw }];
  chat.error = '这份安排没有生成完成，可以继续回复重新整理。';
  destroy(); document.getElementById('app').replaceChildren(await render());
  assert(!document.querySelector('.assistant-log').textContent.includes('tool_calls'));
  assert(!document.querySelector('.assistant-log').textContent.includes('private'));
  await continueChat();
  assert(posts[0].messages.at(-1).role === 'user');
  assert(chat.messages[1].content === raw && !chat.error);
});

await test('异常正文不能变成可执行指令，也不会出现在网页中', 'raw', async () => {
  await sendChat('安排一张时间表');
  assert(chat.error.includes('没有生成完成'));
  assert(!document.querySelector('.assistant-log').textContent.includes('tool_calls'));
  assert(chat.messages.length === 1);
});

await test('对话查询空闲教室会传递日期时段和筛选，不产生记录写入', 'classrooms', async () => {
  await sendChat('下午二教哪里有至少30座的空闲教室？');
  assert(posts.length === 2 && lookups.length === 1 && !chat.error);
  assert(lookups[0].start_time === '14:00' && lookups[0].end_time === '16:00' && lookups[0].min_seats === 30);
  assert(lookups[0].buildings[0] === '二教');
  await wait(() => document.querySelector('.assistant-log').textContent.includes('二教 301'));
});

await test('对话区分教室无数据和没有空闲教室', 'classrooms-missing', async () => {
  await sendChat('查未来某天的空闲教室');
  assert(lookups.length === 1 && !chat.error);
  await wait(() => document.querySelector('.assistant-log').textContent.includes('没有完整教室数据'));
});

await test('明确要求的重叠安排展示占用和原因，取消不保存', 'overlap-cancel', async () => {
  const pending = sendChat('在测试值班期间背单词');
  await wait(() => document.querySelector('.schedule-overlap')?.textContent.includes('10:10–12:00'));
  assert(document.querySelector('.schedule-overlap').textContent.includes('用户要求'));
  assert([...document.querySelectorAll('.sheet button')].some(b => b.textContent === '仍按指定时间保存'));
  cancel(); await pending;
  assert(writes === 0);
});

await test('确认后保存指定重叠时段和确认信息，不修改课表', 'overlap-save', async () => {
  const pending = sendChat('明确按重叠时段安排');
  await wait(() => !!document.querySelector('.sheet .schedule-overlap'));
  [...document.querySelectorAll('.sheet button')].find(b => b.textContent === '仍按指定时间保存').click();
  await pending;
  assert(snapshot.schedules[0].overlap_approval === 'a'.repeat(64));
  assert(posts.length === 2 && writes === 1 && !chat.error);
});

await test('确认前占用变化会更新说明并等待再次确认，不沿用旧确认', 'overlap-race', async () => {
  const pending = sendChat('按指定重叠时段安排');
  await wait(() => !!document.querySelector('.sheet .schedule-overlap'));
  const save = [...document.querySelectorAll('.sheet button')].find(b => b.textContent === '仍按指定时间保存');
  save.click();
  await wait(() => document.querySelector('.sheet .form-error')?.textContent.includes('课表刚有变化'));
  assert(writes === 0 && document.querySelector('.schedule-overlap').textContent.includes('测试值班刚更新'));
  save.click(); await pending;
  assert(writes === 1 && snapshot.schedules[0].overlap_approval === 'b'.repeat(64));
});

destroy();
const passed = results.filter(Boolean).length;
const summary = document.getElementById('summary');
summary.textContent = `${passed} / ${results.length} 通过`;
summary.dataset.status = passed === results.length ? 'passed' : 'failed';
