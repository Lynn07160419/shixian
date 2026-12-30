import * as repo from '../src/repo.js';
import { chat, sendChat, continueChat, newChat, requestHistory, setChatDraft } from '../src/assistant.js';
import { render, destroy } from '../src/pages/assistant.js';
import { closeSheets } from '../src/ui.js';
import { ymd } from '../src/format.js';
import { scheduleSlotAction } from '../src/components/assistant-shortcuts.js';

if (location.port !== '5189') throw new Error('仅允许在独立回归测试站运行。');
const nativeFetch = window.fetch.bind(window);
const tools = await (await nativeFetch('../server/assistant-tools.json')).json();
const assert = (value, message = '断言失败') => { if (!value) throw new Error(message); };
const wait = async check => { for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(r => setTimeout(r, 15)); } throw new Error('等待超时'); };
const results = [], date = '2030-02-04';
const events = [{ date, title: '测试课程', start_time: '10:10', end_time: '12:00' }, { date, title: '测试值班', start_time: '13:00', end_time: '14:50' }];
const snapshot = { app: 'shixian', version: 2, threads: [], entries: [], links: [], todos: [], attachments: [], schedules: [], sequences: {} };
let revision = 0, mode = '', posts = [], checks = 0, writes = 0, deletes = [];
const plan = (time = '12:00–13:00', text = '测试任务') => ({ date, title: '全天安排', items: [{ time, text }] });
const focusPlan = end => ({ ...plan('13:00–' + end, '刷词'), overlap_reason: '用户要求值班期间刷词',
  items: [{ time: '13:00–' + end, text: '刷词', focus: { work_minutes: 60, session_minutes: 25, break_minutes: 5 } }] });
const reply = message => new Response(JSON.stringify({ message: { role: 'assistant', ...message }, revision }) + '\n');
const proposed = draft => reply({ content: '', tool_calls: [{ id: 'plan-' + posts.length, type: 'function', function: { name: 'propose_schedule', arguments: JSON.stringify(draft) } }] });

window.fetch = async (resource, options = {}) => {
  const path = new URL(resource, location.href).pathname, method = options.method || 'GET';
  if (!path.startsWith('/api/shixian/')) return nativeFetch(resource, options);
  if (path.endsWith('/snapshot')) {
    if (method === 'PATCH' && ['gap', 'quick-todo'].includes(mode)) {
      const body = JSON.parse(options.body);
      const key = mode === 'gap' ? 'schedules' : 'todos';
      assert(body.revision === revision && Object.keys(body.changes).every(name => name === key));
      const { put, remove } = body.changes[key];
      snapshot[key] = snapshot[key].filter(row => !remove.includes(row.id) && !put.some(next => next.id === row.id)).concat(put);
      Object.assign(snapshot.sequences, body.sequences);
      writes++;
      return Response.json({ revision: ++revision });
    }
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
    if (mode === 'gap') return reply({ content: '[核对样稿](#/?todo=18) 先看批注。' });
    if (mode === 'quick-todo') return reply({ content: '整理最新样稿' });
    if (mode === 'followups') return reply({ content: '等待确认样稿\n> 想请你确认一下样稿，今天方便看吗？' });
    if (mode === 'read-only' && index === 1) return reply({ content: '', tool_calls: [{ id: 'try-write', type: 'function',
      function: { name: 'add_todo', arguments: JSON.stringify({ title: '不能写入' }) } }] });
    if (mode === 'links') return reply({ content:
      '### 建议\n1. **[待办「校对样稿」](#/inbox)**\n2. [归档资料](#/thread/13?todo=13)\n\n[不存在的记录](#/?todo=777)\n\n<script>示例</script>' });
    if (mode === 'long') return reply({ content: '样例进展\n'.repeat(35) + '本轮结束。' });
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
    if (mode === 'two-days' && body.messages.at(-1).role === 'user') {
      const turn = body.messages.filter(row => row.role === 'user').length;
      if (turn === 1) return proposed(plan());
      if (turn === 2) return proposed({ date: '2030-02-05', title: '明天', items: [{ time: '09:00–10:00', text: '明天任务' }] });
      return proposed(plan('12:15–13:00', '改过的今天任务'));
    }
    if (mode === 'delete-one') {
      if (body.messages.at(-1).role !== 'user') return reply({ content: '好的。' });
      const turn = body.messages.filter(row => row.role === 'user').length;
      const original_date = [null, '2030-02-05', date][turn - 1];
      return reply({ content: '', tool_calls: [{ id: 'delete-' + turn, type: 'function', function: {
        name: 'delete_course', arguments: JSON.stringify({ id: 'c'.repeat(32), version: 1, scope: 'one', original_date }) } }] });
    }
    if (['focus', 'overlap-save', 'overlap-race'].includes(mode) && index === 1) return proposed(focusPlan('14:10'));
    if (['inline', 'save'].includes(mode) && index === 1) return proposed(plan());
    return reply({ content: '已更新这张表。' });
  }
  if (path.endsWith('/study/check-schedule')) {
    checks++;
    const draft = JSON.parse(options.body);
    if (mode === 'gap') return Response.json({ connected: true, conflicts: [], events: [] });
    const overlapping = draft.items[0]?.time.startsWith('13:00');
    const conflict = overlapping || draft.items[0]?.time === '10:30–11:30';
    const changed = mode === 'overlap-race' && checks >= 2;
    const busy = changed ? [events[0], { ...events[1], title: '刚更新的值班' }] : events;
    return Response.json({ connected: true, events: busy,
      conflicts: conflict ? [{ index: 0, error: '时间冲突', events: [busy[overlapping ? 1 : 0]] }] : [],
      overlap_approval: overlapping && draft.overlap_reason ? (changed ? 'b' : 'a').repeat(64) : null });
  }
  if (path.endsWith('/study/calendar')) {
    if (mode === 'gap') return Response.json({ connected: true, courses: [], events: [] });
    const course = { id: 'c'.repeat(32), version: 1, title: '测试课程', start_date: date, start_time: '10:10', end_time: '12:00', place: '待定', recurrence: { freq: 'weekly', weekdays: [0] } };
    return Response.json({ connected: true, courses: [course], revision: 1,
      events: [{ id: course.id, version: 1, date, original_date: date, title: '测试课程', start_time: '10:10', end_time: '12:00', place: '待定' }] });
  }
  if (path.includes('/study/courses/') && method === 'DELETE') {
    deletes.push(JSON.parse(options.body));
    return Response.json({ ok: true });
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
    destroy(); closeSheets(); newChat(); mode = scenario; posts = []; checks = 0; writes = 0; deletes = []; snapshot.schedules = []; revision++;
    await repo.load(); document.getElementById('app').replaceChildren(await render());
    await wait(() => chat.config?.configured);
    await run();
    assert(!document.querySelector('.sheet'), '安排仍弹出阻断对话的弹窗');
    assert(writes === (['gap', 'quick-todo'].includes(mode) ? 2 : ['save', 'overlap-save', 'overlap-race'].includes(mode) ? 1 : 0), '产生了非预期写入');
    results.push(true); line.textContent = '通过 · ' + name;
  } catch (error) { results.push(false); line.textContent = '失败 · ' + name + '：' + error.message; line.className = 'fail'; }
}
const card = () => document.querySelector('.schedule-draft');
const save = () => card().querySelector('.draft-actions .btn.action').click();

await test('一点提问只发快捷问题，保留手写草稿，重复点击不会多发', 'followups', async () => {
  const choices = document.querySelectorAll('.assistant-intents button');
  const input = document.querySelector('.assistant-input');
  assert(choices.length === 4);
  input.value = '另一条还没写完的问题';
  input.dispatchEvent(new Event('input'));
  choices[2].click();
  choices[2].click();
  await wait(() => !chat.busy && document.querySelector('blockquote'));
  assert(posts.length === 1 && posts[0].messages[0].intent === 'followups');
  assert(!JSON.stringify(posts[0]).includes(input.value) && chat.draft === input.value && input.value === '另一条还没写完的问题');
  assert(document.querySelector('.assistant-message--user').textContent === '跟进回复' && !document.querySelector('.sheet'));
});
const findButton = (node, text) => [...node.querySelectorAll('button')].find(button => button.textContent === text);
const inputText = value => {
  const input = document.querySelector('.assistant-input');
  input.value = value; input.dispatchEvent(new Event('input'));
};
await test('快捷排今天成功后直接展示表格，省去第二次模型确认', 'inline', async () => {
  document.querySelector('.assistant-intents button').click();
  await wait(() => !chat.busy && card() && !card().querySelector('.draft-actions .btn.action').disabled);
  assert(posts.length === 1 && posts[0].messages[0].intent === 'plan');
  assert(chat.messages.at(-1).role === 'assistant' && !document.querySelector('.assistant-message--assistant'));
  assert(!card().querySelector('.draft-state').hidden);
});
await test('先做什么启用只读，工具越权时网页也会拦截，能在本轮结束后切换权限', 'read-only', async () => {
  document.querySelectorAll('.assistant-intents button')[1].click();
  assert(chat.readOnly);
  assert(!document.querySelector('.assistant-input').value);
  await wait(() => !chat.busy && posts.length === 2);
  const last = posts[0].messages.at(-1);
  assert(last.read_only && last.intent === 'priorities');
  assert(posts[1].final_only && JSON.parse(posts[1].messages.at(-1).content).error.includes('只读'));
  inputText('下一条请求');
  const menu = document.querySelector('.assistant-composer .choice-menu__button');
  await wait(() => !menu.disabled);
  menu.click();
  document.querySelector('.choice-menu__option[value="act"]').click();
  assert(!chat.readOnly && !chat.intent);
});
await test('跟进回复会单独显示每句草稿，选常用问题可以改问本周进展', 'followups', async () => {
  document.querySelectorAll('.assistant-intents button')[2].click();
  await wait(() => document.querySelector('blockquote button'));
  assert(posts[0].messages[0].intent === 'followups' && posts[0].messages[0].read_only);
  assert(!document.querySelector('.answer-tools'), '跟进草稿只保留每条消息的复制入口');
  assert(document.querySelector('blockquote span').textContent === '想请你确认一下样稿，今天方便看吗？');
  findButton(document, '回顾一周').click();
  await wait(() => !chat.busy && posts.length === 2);
  assert(chat.readOnly && posts[1].messages.at(-1).intent === 'weekly');
});
await test('单句直接记为待办，双击不重复，撤销后清单恢复', 'quick-todo', async () => {
  await sendChat('建议做什么');
  await wait(() => findButton(document, '记待办'));
  const add = findButton(document, '记待办');
  add.click(); add.click();
  await wait(() => repo.listTodos().length === 1 && findButton(document, '撤销'));
  assert(repo.listTodos()[0].title === '整理最新样稿' && writes === 1);
  findButton(document, '撤销').click();
  await wait(() => !repo.listTodos().length && writes === 2);
});
await test('选空档直接问，只排入选定时段，撤销保留已排的其他安排', 'gap', async () => {
  const today = ymd();
  snapshot.todos = [{ id: 18, thread_id: null, title: '核对样稿', done: false, created_at: '2030-01-01T00:00:00Z' }];
  const original = { time: '00:00–00:01', text: '样例安排', done: true };
  snapshot.schedules = [{ id: 19, title: '样例表', date: today, created_at: '2030-01-01T00:00:00Z',
    updated_at: '2030-01-01T00:00:00Z', items: [original] }];
  try {
    revision++;
    await repo.load();
    await wait(() => document.querySelector('.today-gap'));
    document.querySelector('.today-gap').click();
    const dialog = document.querySelector('.sheet');
    const last = dialog.querySelector('.chat-choice:last-child');
    last.click();
    await wait(() => !chat.busy && document.querySelector('.answer-plan'));
    const question = posts[0].messages[0];
    assert(posts.length === 1 && question.read_only && question.intent === 'gap');
    const action = document.querySelector('.answer-plan');
    const time = action.textContent.replace('排入 ', '');
    assert(question.content.includes(time) && time.endsWith('24:00') && !writes);
    action.click();
    await wait(() => repo.scheduleOn(today).items.length === 2 && findButton(document, '撤销'));
    const rows = repo.scheduleOn(today).items;
    assert(rows[0].done && rows[1].time === time && rows[1].todo_id === 18 && posts.length === 1);
    findButton(document, '撤销').click();
    await wait(() => writes === 2 && repo.scheduleOn(today).items.length === 1);
    assert(repo.scheduleOn(today).items[0].done && repo.scheduleOn(today).items[0].text === original.text);
  } finally { snapshot.todos = []; }
});
await test('空档后来有安排，点原建议不会覆盖新记录', 'slot-taken', async () => {
  const today = ymd();
  const task = { id: 18, thread_id: null, title: '核对样稿', done: false, created_at: '2030-01-01T00:00:00Z' };
  const action = scheduleSlotAction({ date: today, start: 1439, end: 1440 }, task);
  document.getElementById('app').append(action);
  snapshot.todos = [task];
  snapshot.schedules = [{ id: 19, title: '已排满', date: today, created_at: '2030-01-01T00:00:00Z',
    updated_at: '2030-01-01T00:00:00Z', items: [{ time: '23:59–24:00', text: '保留的安排', done: false }] }];
  try {
    revision++;
    action.click();
    await wait(() => document.querySelector('.toast-wrap')?.textContent.includes('空档有变化'));
    assert(!writes && repo.scheduleOn(today).items[0].text === '保留的安排');
  } finally { snapshot.todos = []; }
});
await test('替换前列出会被移除的已保存内容，取消后不影响原表', 'inline', async () => {
  snapshot.schedules = [{ ...plan('15:00–16:00', '保留任务'), id: 9, created_at: '2030-02-01T00:00:00Z',
    updated_at: '2030-02-02T00:00:00Z', items: [{ time: '15:00–16:00', text: '保留任务', done: false }] }];
  revision++;
  await sendChat('重排今天'); await wait(() => card() && !card().querySelector('.draft-actions .btn.action').disabled);
  assert(card().querySelector('.draft-warning').textContent.includes('保留任务'));
  save(); await wait(() => document.querySelector('.sheet'));
  assert(document.querySelector('.sheet').textContent.includes('15:00–16:00 保留任务'));
  findButton(document.querySelector('.sheet'), '取消').click();
  await wait(() => !document.querySelector('.sheet') && !card().querySelector('.draft-actions .btn.action').disabled);
  assert(!writes && repo.scheduleOn(date).items[0].text === '保留任务');
});
await test('回复里的旧收件箱链接直接定位随手待办，失效链接不能点，原始内容不会解析成 HTML', 'links', async () => {
  snapshot.todos = ['校对样稿', '归档资料'].map((title, i) => ({
    id: 12 + i, title, thread_id: null, due_date: null, done: false, done_at: null, sort_order: 0, created_at: '2030-01-01T00:00:00Z',
  }));
  try {
    revision++;
    await repo.load();
    await sendChat('先做什么');
    await wait(() => document.querySelector('.answer-tools'));
    const text = document.querySelector('.assistant-message--assistant .assistant-message__text');
    assert(text.querySelector('strong a')?.getAttribute('href') === '#/?todo=12');
    assert(text.querySelectorAll('a').length === 2 && text.querySelectorAll('li a')[1].getAttribute('href') === '#/?todo=13');
    assert(!text.querySelector('script') && text.textContent.includes('<script>'));
    findButton(document, '给这几项排时间').click();
    await wait(() => !chat.busy && posts.length === 2);
    const request = posts[1].messages.at(-1);
    assert(request.content.includes('校对样稿') && request.content.includes('归档资料') && request.read_only);
    assert(request.intent === 'plan' && request.source.todos.join() === '12,13');
    setChatDraft(request.content, { source: request.source });
    inputText(chat.draft + '\n每项半小时。');
    assert(chat.source.todos.join() === '12,13');
    inputText(chat.draft.replace('· 校对样稿\n', ''));
    assert(chat.source.todos.join() === '13');
    inputText('');
    assert(!chat.source);
    assert(!document.querySelector('.answer-tools [aria-label="记成待办"]'));
  } finally { snapshot.todos = []; }
});
await test('手动微调可撤销，新对话保留草稿和安排，恢复后继续询问会带上修改后的内容', 'inline', async () => {
  await sendChat('排一份安排'); await wait(() => card() && !card().querySelector('.draft-actions .btn.action').disabled);
  assert(!findButton(card(), '微调') && card().querySelector('.schedule-table__time button.slot-edit'));
  const edit = async value => {
    card().querySelector('button.slot-edit').click();
    const panel = document.querySelector('.sheet');
    assert(!panel.querySelector('[aria-label="安排日期"]'));
    panel.querySelector('[aria-label="安排内容"]').value = value;
    findButton(panel, '更新草案').click();
    await wait(() => !document.querySelector('.sheet') && card().textContent.includes(value));
  };
  await edit('新任务');
  findButton(card(), '撤销调整').click();
  await wait(() => card().textContent.includes('测试任务') && !card().textContent.includes('新任务'));
  await edit('再次修改的任务');
  inputText('再给我留半小时');
  findButton(document, '新对话').click();
  assert(!chat.draft && !chat.messages.length);
  findButton(document, '历史').click();
  document.querySelector('.chat-history__open').click();
  assert(chat.draft === '再给我留半小时' && card().textContent.includes('再次修改的任务'));
  findButton(document, '发送').click();
  await wait(() => !chat.busy && posts.length === 3);
  const result = JSON.parse(posts.at(-1).messages.find(row => row.role === 'tool').content);
  assert(result.edited && !result.saved && result.draft.items[0].text === '再次修改的任务');
});
await test('从上文发送新问题会跟到最新回复，四个常用操作保持直接可点', 'long', async () => {
  inputText('第一条问题'); findButton(document, '发送').click();
  await wait(() => document.querySelector('.answer-tools'));
  window.scrollTo(0, 0);
  await new Promise(resolve => requestAnimationFrame(resolve));
  inputText('下一条问题'); findButton(document, '发送').click();
  await wait(() => document.querySelectorAll('.answer-tools').length === 2);
  assert(document.querySelector('.assistant-message:last-child').getBoundingClientRect().bottom <= window.innerHeight);
  assert(document.querySelectorAll('.assistant-dock .assistant-intents button').length === 4);
  assert(!document.querySelector('.sheet'));
});
await test('长对话只裁掉完整旧轮次，保留当前工具调用及其结果', 'legacy', async () => {
  const history = Array.from({ length: 100 }, (_, i) => [{ role: 'user', content: String(i) },
    { role: 'assistant', content: '', tool_calls: [{ id: String(i) }] },
    { role: 'tool', tool_call_id: String(i), content: '{}' }]).flat();
  const output = requestHistory(history);
  assert(output.length <= 280 && output[0].role === 'user' && output.at(-1).tool_call_id === '99');
  assert(output.length % 3 === 0 && history.length === 300);
});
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
  await sendChat('安排今天'); await wait(() => !!card() && !card().querySelector('.draft-actions .btn.action').disabled);
  save(); await wait(() => card()?.dataset.saved === 'true');
  assert(snapshot.schedules[0].items.length === 1 && card().textContent.includes('已保存'));
});
await test('指定重叠与学习节奏可保存并保持原课表', 'overlap-save', async () => {
  await sendChat('明确在值班中刷词'); await wait(() => !!card() && !card().querySelector('.draft-actions .btn.action').disabled);
  save(); await wait(() => card()?.dataset.saved === 'true');
  const item = snapshot.schedules[0];
  assert(item.overlap_approval === 'a'.repeat(64) && item.items[0].focus.work_minutes === 60);
});
await test('保存前课表变化会更新这张表并要求再核对一次', 'overlap-race', async () => {
  await sendChat('值班期间刷词'); await wait(() => !!card() && !card().querySelector('.draft-actions .btn.action').disabled);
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
await test('先排今天再排明天：两天的草案各留一张，今天那张没保存也还在', 'two-days', async () => {
  await sendChat('排今天'); await wait(() => !!card());
  await sendChat('再排明天'); await wait(() => document.querySelectorAll('.schedule-draft').length === 2);
  let cards = [...document.querySelectorAll('.schedule-draft')];
  assert(cards[0].textContent.includes('2030-02-04') && cards[0].textContent.includes('测试任务'), '今天的草案不见了');
  assert(cards[1].textContent.includes('2030-02-05') && cards[1].textContent.includes('明天任务'));
  await wait(() => !cards[0].querySelector('.draft-actions .btn.action').disabled);
  assert(cards[0].dataset.saved === 'false', '今天的草案应仍可保存');
  await sendChat('今天改一下'); await wait(() => document.querySelector('.schedule-draft:last-of-type')?.textContent.includes('改过的今天任务'));
  cards = [...document.querySelectorAll('.schedule-draft')];
  assert(cards.length === 2 && cards[0].textContent.includes('2030-02-05') && cards[1].textContent.includes('改过的今天任务')
    && !document.querySelector('#app').textContent.includes('测试任务'), '同一天的旧草案应被新草案替换，并移到最新一轮');
});
await test('删某一次课：没写日期或那天没有这次就不删，删前写明日期和时段', 'delete-one', async () => {
  await sendChat('明天不用上测试课程了');
  assert(posts.length === 2 && posts[1].final_only, '拦下后应让模型直接答复');
  assert(JSON.parse(posts[1].messages.at(-1).content).error.includes('original_date'), '没写日期也没有拦下');
  await sendChat('是 2 月 5 日那次');
  assert(JSON.parse(posts[3].messages.at(-1).content).error.includes('没有这一次'), '那天没有这次课却没有拦下');
  assert(!deletes.length, '拦下的删除仍发出了请求');
  const third = sendChat('是 2 月 4 日那次');
  await wait(() => document.querySelector('.sheet'));
  const dialog = document.querySelector('.sheet');
  assert(dialog.textContent.includes('2月4日（周一）10:10–12:00 这一次'), '确认框没写明日期和时段：' + dialog.textContent);
  [...dialog.querySelectorAll('button')].find(button => button.textContent === '删除').click();
  await third;
  assert(deletes.length === 1 && deletes[0].original_date === date && deletes[0].scope === 'one');
  const done = () => [...document.querySelectorAll('.assistant-result')].some(row => row.textContent.includes('已删除课表「测试课程」2月4日（周一）10:10–12:00 这一次'));
  await wait(done);
});
destroy();
const passed = results.filter(Boolean).length, summary = document.getElementById('summary');
summary.textContent = `${passed} / ${results.length} 通过`;
summary.dataset.status = passed === results.length ? 'passed' : 'failed';
