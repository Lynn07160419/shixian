import * as repo from '../src/repo.js';
import * as db from '../src/db.js';
import { serializeBackup, prepareBackup } from '../src/backup.js';
import { composerCard } from '../src/components/composer.js';
import { promptDialog, closeSheets, toast, sheet } from '../src/ui.js';
import { parseTitles, bulkNewThreads } from '../src/components/bulk-new.js';
import { render as home } from '../src/pages/home.js';
import { render as inbox } from '../src/pages/inbox.js';
import { render as detail, destroy as destroyDetail } from '../src/pages/thread.js';
import { renderWorkMap, taskMeter } from '../src/components/work-map.js';
import { render as settings } from '../src/pages/settings.js';
import { start } from '../src/router.js';
import { executeAssistantTool } from '../src/assistant-actions.js';
import { render as tasks } from '../src/pages/tasks.js';
import { editRecord } from '../src/components/entry-actions.js';
import { editSlot } from '../src/components/slot-editor.js';
import { render as schedules } from '../src/pages/schedules.js';
import { scheduleDraftPreview, scheduleTable, markScheduleNow } from '../src/components/schedule.js';
import { openQuickJump } from '../src/components/quick-jump.js';
import { render as searchPage } from '../src/pages/search.js';
import { pickThreads } from '../src/components/thread-picker.js';
const results = [];
const assert = (value, message = '断言失败') => { if (!value) throw new Error(message); };
const equal = (a, b) => assert(JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
const waitFor = async (check) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('等待操作完成超时');
};
async function rejects(fn, text = '') {
  try { await fn(); } catch (error) { assert(error.message.includes(text), error.message); return; }
  throw new Error('预期失败，但操作成功了');
}
async function reset() {
  destroyDetail(); closeSheets(); document.getElementById('app').replaceChildren();
  await repo.restore({ app: 'shixian', version: 1, threads: [], entries: [], links: [], todos: [], attachments: [] });
}
async function test(name, run) {
  const line = document.createElement('li');
  document.getElementById('results').appendChild(line);
  try { await reset(); await run(); results.push({ name, pass: true }); line.className = 'pass'; line.textContent = `通过 · ${name}`; }
  catch (error) { results.push({ name, pass: false, error: error.stack }); line.className = 'fail'; line.textContent = `失败 · ${name}：${error.message}`; }
}
const thread = (title = '测试事线') => repo.createThread({ title });
const mount = (node) => document.getElementById('app').replaceChildren(node);
const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
const button = (root, text) => [...root.querySelectorAll('button')].find((node) => node.textContent === text);
const menuFor = (trigger) => document.getElementById(trigger.getAttribute('aria-controls'));
function chooseMenuOption(trigger, value) {
  trigger.click();
  const menu = menuFor(trigger);
  assert(!menu.hidden);
  menu.querySelector(`[role="menuitemradio"][value="${value}"]`).click();
  assert(menu.hidden);
}
const chooseHomeFilter = (status) => chooseMenuOption(document.querySelector('.home-filter'), status);
const emptyBefore = () => JSON.stringify(repo.dump());
const recordCount = () => repo.dump().entries.length;

async function run() {
  if (location.port !== '5189') throw new Error('请先运行 node tools/test-server.mjs，再打开专用测试网址。');
  await repo.load();
  const assistantTools = await (await fetch('../server/assistant-tools.json')).json();
  const assistantAction = (name, args, expectedRevision = repo.revision()) => executeAssistantTool({
    id: 'regression-action', function: { name, arguments: JSON.stringify(args) },
  }, assistantTools, { expectedRevision });
  await test('新建事项和整张清单一起保存，任一项失败都不留下空事项', async () => {
    await rejects(() => repo.createThread({ title: '样例', todos: ['准备', '  '] }), '还没写内容');
    equal(repo.dump().threads, []);
    equal(repo.dump().todos, []);
    mount(home());
    button(document, '新建事项').click();
    type(document.querySelector('.sheet [aria-label="事项名称"]'), '样例项目');
    type(document.querySelector('.sheet [aria-label="初始待办"]'), '1. 收集材料\n- 联系确认\n收集材料');
    button(document.querySelector('.sheet'), '明天').click();
    button(document, '建立').click();
    await waitFor(() => repo.listTodos().length === 2 && !document.querySelector('.sheet'));
    const [owner] = repo.listThreads();
    equal([owner.title, owner.due_date], ['样例项目', repo.addDays(repo.todayYmd(), 1)]);
    equal(repo.todosOfThread(owner.id).map(item => item.title), ['收集材料', '联系确认']);
  });
  await test('日期建议需点选，随手待办移进事项后记录、日期和安排关联都保留', async () => {
    const owner = await thread();
    mount(home());
    const box = document.querySelector('.compose--home textarea');
    type(box, '明天寄出样品');
    const suggested = document.querySelector('.date-suggestion');
    assert(!suggested.hidden && !repo.listTodos().length);
    suggested.click();
    button(document, '存为待办').click();
    await waitFor(() => repo.listTodos().length);
    const [todo] = repo.listTodos();
    const date = repo.addDays(repo.todayYmd(), 1);
    equal([todo.thread_id, todo.title, todo.due_date], [null, '明天寄出样品', date]);
    await repo.saveSchedule({ date, title: '安排', items: [{ text: '打包', time: '09:00–09:30', todo_id: todo.id }] });
    mount(tasks());
    button(document, todo.title).click();
    document.querySelector('.todo-owner').click();
    document.querySelector(`[data-choice-key="thread:${owner.id}"]`).click();
    button(document, '确认归属').click();
    await waitFor(() => document.querySelector('.todo-owner').textContent.includes(owner.title));
    button(document, '保存').click();
    await waitFor(() => repo.getTodo(todo.id).thread_id === owner.id);
    equal(repo.todosOfThread(null).length, 0);
    equal(repo.getTodo(todo.id).due_date, date);
    equal(repo.scheduleOn(date).items[0].thread_id, owner.id);
    equal(document.querySelector('.task-origin a').textContent, owner.title);
  });
  await test('从进展提取下一步时沿用归属，原文、附件和记录数量不变', async () => {
    const owner = await thread();
    const content = '补一张示意图\n附件是旧版';
    await repo.recordEntry({ content, threadIds: [owner.id], attachments: [{ name: '样例.txt', blob: new Blob(['旧版']) }] });
    const [entry] = repo.entriesOfThread(owner.id);
    editRecord(entry);
    button(document, '根据这条记录加待办').click();
    const input = document.querySelector('.sheet [aria-label="待办内容"]');
    equal(input.value, '补一张示意图');
    type(input, '更新示意图');
    button(input.closest('.sheet'), '保存').click();
    await waitFor(() => repo.listTodos().length && !document.querySelector('.sheet'));
    equal(repo.todosOfThread(owner.id)[0].title, '更新示意图');
    equal(repo.entriesOfThread(owner.id).map(e => e.content), [content]);
    equal(await repo.dump({ includeBlobs: true }).attachments[0].blob.text(), '旧版');
  });
  await test('搜索和快捷跳转能找到已保存的安排，同名任务先列未来再列过去', async () => {
    const today = repo.todayYmd();
    for (const day of [-2, -3, 3, 2]) {
      await repo.saveSchedule({ date: repo.addDays(today, day), title: '整日计划',
        items: [{ time: '17:00–18:00', text: '复核样稿' }, { time: '09:30–10:00', text: '收集材料' }] });
    }
    const matches = repo.searchSchedules('收集材料');
    equal(matches.map(hit => hit.date), [2, 3, -2, -3].map(day => repo.addDays(today, day)));
    equal(repo.searchSchedules(matches[0].date)[0].index, -1);
    mount(await searchPage({ query: new URLSearchParams({ q: '收集材料' }) }));
    const first = document.querySelector('.search-result');
    equal(first.dataset.navKey, `plan:${matches[0].id}:1`);
    assert(first.textContent.includes('09:30–10:00'));
    const dialog = openQuickJump();
    type(dialog.body.querySelector('.jump__input'), '复核样稿');
    assert(dialog.body.querySelector('.jump__option.is-active').textContent.includes(matches[0].date));
    dialog.close();
  });
  await test('清单区分逾期、完成与已完结事项，搜索仍能找回旧待办', async () => {
    const today = repo.todayYmd();
    const owner = await repo.createThread({ title: '样例项目', due_date: today });
    const stale = await repo.addTodo(owner.id, '核对清单', repo.addDays(today, -1));
    const old = await repo.createThread({ title: '早期样例', todos: ['上次的清单'] });
    const [archive] = repo.todosOfThread(old.id);
    await repo.updateThread(old.id, { status: 'done' });
    const done = await repo.addTodo(null, '完成的清单', today);
    await repo.updateTodo(done.id, { done: true });
    equal(repo.attentionItems()[0].todo.id, stale.id);
    mount(tasks());
    equal(document.querySelectorAll('.task-row').length, 1);
    equal(document.querySelector('[data-group="overdue"] .todo__text').textContent, stale.title);
    mount(tasks({ query: new URLSearchParams({ view: 'done' }) }));
    equal(document.querySelector('.task-row .todo__text').textContent, done.title);
    mount(await searchPage({ query: new URLSearchParams({ q: '清单' }) }));
    for (const todo of [archive, done, stale]) assert(document.querySelector(`.search-result[data-nav-key="todo:${todo.id}"]`));
  });
  await test('批量改期只操作筛选结果，撤销分别恢复有日期和无日期的待办', async () => {
    const owner = await repo.createThread({ title: '样例项目', todos: ['样例甲', '样例乙'] });
    const [first, second] = repo.todosOfThread(owner.id);
    await repo.updateTodo(first.id, { due_date: '2030-02-01' });
    const untouched = await repo.addTodo(null, '别的任务');
    mount(tasks({ query: new URLSearchParams({ q: owner.title }) }));
    button(document, '批量改期').click();
    button(document, '全选这 2 项').click();
    type(document.querySelector('.sheet input[type=date]'), '2030-02-04');
    button(document, '给 2 项改期').click();
    const dates = () => [first, second, untouched].map(item => repo.getTodo(item.id).due_date);
    await waitFor(() => document.querySelector('.toast')?.textContent.includes('2 项截止日'));
    equal(dates(), ['2030-02-04', '2030-02-04', null]);
    button(document.querySelector('.toast'), '撤销').click();
    await waitFor(() => !repo.getTodo(second.id).due_date);
    equal(dates(), ['2030-02-01', null, null]);
  });
  await test('手动排时间先拦截重叠，改开始时间保留时长，保存不丢旧勾选和专注节奏', async () => {
    const date = '2030-02-04';
    const todo = await repo.addTodo(null, '样例任务');
    const focus = { work_minutes: 25, session_minutes: 25, break_minutes: 5 };
    const before = await repo.saveSchedule({ date, title: '样例安排',
      items: [{ text: todo.title, time: '08:00–08:30', focus, done: true }] }, { manual: true });
    let saved;
    editSlot({ date, todo, onSaved: day => { saved = day; } });
    const input = document.querySelector('.sheet [aria-label="开始时间"]');
    await waitFor(() => input.value);
    equal(input.value, '08:30');
    type(input, '08:15');
    button(document, '保存').click();
    await waitFor(() => document.querySelector('.sheet .form-error').textContent.includes('重叠'));
    equal(repo.scheduleOn(date), before);
    type(input, '09:15');
    equal(document.querySelector('.sheet [aria-label="结束时间"]').value, '09:45');
    button(document, '保存').click();
    await waitFor(() => saved === date);
    const [old, added] = repo.scheduleOn(date).items;
    equal(old.focus, focus);
    equal([old.done, added.todo_id, added.done], [true, todo.id, false]);
    await repo.updateTodo(todo.id, { done: true });
    const backup = await serializeBackup(repo.dump({ includeBlobs: true }));
    await repo.restore(backup);
    equal(repo.scheduleOn(date).items.map(item => item.done), [true, true]);
  });
  await test('待办和原事项移除后，安排保留时间与完成状态，旧链接解除', async () => {
    const date = '2030-02-04';
    const owner = await thread();
    const todo = await repo.addTodo(owner.id, '完成样稿');
    await repo.saveSchedule({ date, title: '样例', items: [{ time: '08:00–08:30', text: todo.title, todo_id: todo.id }] });
    await repo.updateTodo(todo.id, { done: true });
    await repo.deleteTodo(todo.id);
    const row = () => repo.scheduleOn(date).items[0];
    equal([row().thread_id, row().todo_id], [owner.id, null]);
    await repo.deleteThread(owner.id);
    equal([row().thread_id, row().todo_id, row().time, row().text, row().done], [null, null, '08:00–08:30', todo.title, true]);
  });
  await test('另一端改了同一字段时保留新值，互不影响的改动可以合并', async () => {
    const previous = await repo.addTodo(null, '旧标题');
    await repo.updateTodo(previous.id, { title: '新标题' });
    await rejects(() => repo.updateTodo(previous.id, { title: '未更新窗口' }, { previous }), '刚有更新');
    await repo.updateTodo(previous.id, { due_date: '2030-02-04' }, { previous });
    const saved = repo.getTodo(previous.id);
    equal([saved.title, saved.due_date], ['新标题', '2030-02-04']);
  });
  await test('跨天移动避开目标日的时段，两天同时提交，旧窗口的移动不会复制出第二份', async () => {
    const date = '2030-02-04', target = '2030-02-05';
    const todo = await repo.addTodo(null, '材料', date);
    const item = { text: '写样稿', time: '09:00–10:00', todo_id: todo.id };
    const first = await repo.saveSchedule({ date, title: '原定计划', items: [item, { text: '核对', time: '11:00–11:30' }] });
    const other = await repo.saveSchedule({ date: target, title: '次日计划', items: [{ text: '样例', time: '09:00–09:30' }] });
    function openMove() {
      editSlot({ date, index: 0, onSaved: (day, removed, i) => { result = [day, removed, i]; } });
      const input = document.querySelector('.sheet [aria-label="安排日期"]');
      type(input, target);
      input.dispatchEvent(new Event('change'));
    }
    let result;
    openMove();
    button(document, '移动并保存').click();
    await waitFor(() => document.querySelector('.sheet .form-error').textContent.includes('重叠'));
    type(document.querySelector('.sheet [aria-label="开始时间"]'), '09:30');
    await repo.setScheduleItemDone(first.id, 0, true);
    button(document, '移动并保存').click();
    await waitFor(() => document.querySelector('.sheet .form-error').textContent.includes('有更新'));
    equal(repo.scheduleOn(target), other);
    equal(repo.scheduleOn(date).items.length, 2);
    closeSheets();
    openMove();
    type(document.querySelector('.sheet [aria-label="开始时间"]'), '09:30');
    button(document, '移动并保存').click();
    await waitFor(() => result);
    equal(result, [target, false, 1]);
    equal(repo.scheduleOn(date).items.map(row => row.text), ['核对']);
    equal(repo.scheduleOn(target).items[1], { ...repo.scheduleOn(target).items[1], ...item, done: true, time: '09:30–10:30' });
    equal(repo.getTodo(todo.id).due_date, date);
  });
  await test('排周三时拦下周一任务、已完成待办和错误关联，唯一同名待办自动定位', async () => {
    const monday = await repo.addTodo(null, '周一交初稿');
    const done = await repo.addTodo(null, '已交稿');
    await repo.updateTodo(done.id, { done: true });
    const task = await repo.addTodo(null, '校对文稿');
    const plan = (text, todo_id) => ({ date: '2030-02-06', title: '样例安排', items: [{ time: '09:00–09:30', text, todo_id }] });
    await rejects(() => assistantAction('propose_schedule', plan('交初稿', monday.id)), '周三');
    await rejects(() => assistantAction('propose_schedule', plan('周一交初稿')), '周一');
    await rejects(() => assistantAction('propose_schedule', plan('校对文稿', monday.id)), '核对');
    await rejects(() => assistantAction('propose_schedule', plan('已交稿', done.id)), '已完成');
    const result = await assistantAction('propose_schedule', plan('校对文稿'));
    equal(result.draft.items[0].todo_id, task.id);
    equal(repo.listSchedules(), []);
  });
  await test('模型给晚餐和工作填了同一编号时，勾选晚餐不完成待办', async () => {
    const owner = await thread('样例事项');
    const todo = await repo.addTodo(owner.id, '核对样稿');
    const ids = { todo_id: todo.id, thread_id: owner.id };
    const result = await assistantAction('propose_schedule', {
      date: '2030-02-06', title: '样例安排', items: [
        { time: '18:00–18:40', text: '晚餐', ...ids },
        { time: '20:30–21:15', text: todo.title, ...ids },
      ],
    });
    const [dinner, work] = result.draft.items;
    assert(!dinner.todo_id && !dinner.thread_id);
    equal(work.todo_id, todo.id);
    const saved = await repo.saveSchedule(result.draft);
    await repo.setScheduleItemDone(saved.id, 0, true);
    assert(!repo.getTodo(todo.id).done);
    await repo.setScheduleItemDone(saved.id, 1, true);
    assert(repo.getTodo(todo.id).done);
  });
  await test('用户已保存的自定义待办名称允许在草案里挪时间', async () => {
    const todo = await repo.addTodo(null, '核对样稿');
    const date = '2030-02-06';
    const row = { text: '逐项检查', todo_id: todo.id };
    await repo.saveSchedule({ date, title: '样例安排', items: [{ ...row, time: '09:00–09:30' }] });
    const result = await assistantAction('propose_schedule', {
      date, title: '样例安排', items: [{ ...row, time: '11:00–11:30' }],
    });
    equal(result.draft.items[0].todo_id, todo.id);
  });
  await test('已在别处改过同日安排，重新打开对话仍不能用旧草案覆盖', async () => {
    const date = '2030-02-04';
    const draft = { date, title: '样例安排', items: [{ time: '09:00–09:30', text: '准备' }] };
    const before = await repo.saveSchedule(draft);
    const proposed = await assistantAction('propose_schedule', draft);
    equal(proposed.basedOn, before.updated_at);
    await repo.setScheduleItemDone(before.id, 0, true);
    const view = scheduleDraftPreview(proposed.draft, { basedOn: proposed.basedOn });
    mount(view.node);
    assert(view.node.querySelector('.draft-actions .btn.action').disabled);
    assert(!view.node.querySelector('a[href*="schedules"]').hidden);
    assert(view.node.textContent.includes('已有更新'));
  });
  await test('草案先展示再保存，勾选关联待办，备份恢复后按日期保留', async () => {
    const owner = await thread('保留的事项');
    const todo = await repo.addTodo(owner.id, '处理申请');
    await repo.recordEntry({ content: '保留的进展', threadIds: [owner.id], attachments: [{ name: '原附件.txt', blob: new Blob(['原附件']) }] });
    const plan = { date: '2025-02-01', title: '这一天的安排', items: [
      { time: '09:00–10:00', text: '处理申请', todo_id: todo.id, thread_id: owner.id },
      { time: '下午', text: '留出整理时间' },
    ] };
    const proposed = await assistantAction('propose_schedule', plan);
    assert(proposed.proposed && proposed.ok);
    equal(repo.listSchedules().length, 0);
    const preview = scheduleDraftPreview(proposed.draft);
    mount(preview.node);
    await repo.addTodo(null, '确认前保存的另一项待办');
    button(preview.node, '保存安排').click();
    await waitFor(() => repo.listSchedules().length === 1);
    const saved = repo.scheduleOn(plan.date);
    mount(await schedules({ query: new URLSearchParams({ date: plan.date }) }));
    document.querySelector('.schedule-check').click();
    await waitFor(() => repo.todosOfThread(owner.id)[0].done);
    equal(repo.listSchedules().length, 1);
    await rejects(() => repo.setScheduleItemDone(saved.id, 0, false, { expectedUpdatedAt: '2000-01-01' }), '调整');
    const backup = await serializeBackup(repo.dump({ includeBlobs: true }));
    await repo.restore(backup);
    equal(repo.scheduleOn(plan.date).items[0].done, true);
    equal(await repo.dump({ includeBlobs: true }).attachments[0].blob.text(), '原附件');
    equal(repo.inboxCount(), 0);
    await repo.deleteSchedule(saved.id);
    equal(repo.listSchedules().length, 0);
    equal(repo.entriesOfThread(owner.id)[0].content, '保留的进展');
    equal(repo.todosOfThread(owner.id)[0].done, true);
  });
  await test('安排表一条任务一个勾选框：专注节奏挂在任务下，停课的课划掉且不占用，现在那一段会标出来', async () => {
    const owner = await thread('样例事项');
    const schedule = { date: '2025-02-02', title: '安排', items: [
      { time: '13:20–15:10', text: '定选题与内容', thread_id: owner.id, done: false, focus: { work_minutes: 90, session_minutes: 45, break_minutes: 10 } },
      { time: '15:10–16:00', text: '写 PPT', done: false },
    ] };
    const changes = [];
    const table = scheduleTable(schedule, { interactive: true, onChange: (index, done) => changes.push([index, done]), events: [
      { date: schedule.date, title: '样例课程（停课）', start_time: '15:10', end_time: '18:00', building: '样例楼', room: '101', cancelled: true }] });
    mount(table);
    const rows = [...table.querySelectorAll('tbody tr')];
    equal(rows.map(row => row.cells[0].textContent), ['13:20–15:10', '15:10–18:00', '15:10–16:00']);
    equal(table.querySelectorAll('.schedule-check').length, 2);
    const task = rows[0];
    equal([...task.querySelectorAll('.schedule-rhythm li')].map(li => li.textContent),
      ['13:20–14:05专注 45 分钟', '14:05–14:15休息 10 分钟', '14:15–15:00专注 45 分钟', '15:00–15:10机动 10 分钟']);
    equal([...task.querySelectorAll('a')].map(link => link.textContent), ['定选题与内容']);
    task.querySelector('.schedule-check').click();
    equal(changes, [[0, true]]);
    equal(rows[1].dataset.cancelled, 'true');
    equal(rows[1].querySelector('.schedule-task__title').textContent, '样例课程（样例楼 101）');
    equal(rows[1].querySelector('.schedule-tag').textContent, '停课');
    equal(rows[2].dataset.nested, 'false');
    markScheduleNow(table, 14 * 60 + 10);
    equal(rows.map(row => row.dataset.now), ['true', 'false', 'false']);
    equal(task.querySelector('[aria-current="time"]').textContent, '14:05–14:15休息 10 分钟');
    equal(rows[0].querySelector('.schedule-now').textContent, '现在');
    markScheduleNow(table, 15 * 60 + 30);
    equal(rows.map(row => row.dataset.now), ['false', 'false', 'true']);
    equal(table.querySelectorAll('.schedule-now').length, 1);
    markScheduleNow(table, null);
    equal(table.querySelectorAll('.schedule-now, [aria-current]').length, 0);
  });
  await test('聊天操作校验参数和修订号，拒绝用过时资料覆盖刚保存的记录', async () => {
    const owner = await thread('测试事项');
    const todo = await repo.addTodo(owner.id, '原待办');
    const revision = repo.revision();
    await repo.updateTodo(todo.id, { title: '另一端刚更新的待办' });
    await rejects(() => assistantAction('update_todo', { id: todo.id, patch: { done: true } }, revision), '更新');
    await rejects(() => assistantAction('update_todo', { id: todo.id, patch: { done: 'false' } }), '格式');
    equal(repo.todosOfThread(owner.id)[0].title, '另一端刚更新的待办');
    equal(repo.todosOfThread(owner.id)[0].done, false);
    const saved = await assistantAction('update_todo', { id: todo.id, patch: { done: true } });
    assert(saved.ok && saved.modified);
    equal(repo.todosOfThread(owner.id)[0].done, true);
  });
  await test('聊天查阅和修改进展保留附件，删除取消和确认分别生效', async () => {
    const owner = await thread('保留事项');
    const entry = await repo.recordEntry({ content: '原进展', threadIds: [owner.id],
      attachments: [{ name: '原附件.txt', blob: new Blob(['保留原附件'], { type: 'text/plain' }) }] });
    const attachment = repo.dump({ includeBlobs: true }).attachments[0];
    const read = await assistantAction('get_records', { kind: 'attachments', thread_id: owner.id });
    equal(read.records.length, 1);
    assert(!Object.hasOwn(read.records[0], 'blob') && !Object.hasOwn(read.records[0], 'data_base64'));
    await assistantAction('update_entry', { id: entry.id, patch: { content: '修订后的进展' } });
    equal(await repo.dump({ includeBlobs: true }).attachments[0].blob.text(), await attachment.blob.text());
    const cancelled = assistantAction('delete_entry', { id: entry.id });
    await waitFor(() => !!document.querySelector('.sheet'));
    button(document.querySelector('.sheet'), '取消').click();
    assert((await cancelled).cancelled);
    equal(repo.entriesOfThread(owner.id).length, 1);
    const deleting = assistantAction('delete_entry', { id: entry.id });
    await waitFor(() => !!document.querySelector('.sheet'));
    button(document.querySelector('.sheet'), '删除').click();
    assert((await deleting).ok);
    equal(repo.entriesOfThread(owner.id).length, 0);
    equal(repo.dump().attachments.length, 0);
    equal(repo.getThread(owner.id).title, '保留事项');
  });
  await test('空库首页能渲染，首次建立后留在首页', async () => {
    mount(await home());
    assert(document.querySelector('.project-list').hidden);
    button(document, '新建事项').click();
    const input = document.querySelector('.sheet input'); type(input, '第一件事');
    button(document.querySelector('.sheet'), '建立').click();
    await waitFor(() => repo.listThreads().length === 1);
    assert(!location.hash.includes('/thread/')); assert(document.querySelector('.project.is-fresh'));
  });
  await test('全部完结后显示收尾提示，不再当成新用户', async () => {
    const t = await thread(); await repo.updateThread(t.id, { status: 'done' });
    mount(await home()); assert(document.getElementById('app').textContent.includes('告一段落'));
    assert(!document.getElementById('app').textContent.includes('建第一条'));
  });
  await test('首页一键完结有分支的事项，查看已完结并撤销，保留草稿和原分支状态', async () => {
    const p = await thread('活动筹备');
    const a = await repo.createThread({ title: '确认时间', parent_id: p.id, status: 'waiting' });
    const b = await repo.createThread({ title: '场地安排', parent_id: p.id, status: 'done' });
    const todo = await repo.addTodo(a.id, '等回信', repo.todayYmd());
    mount(home());
    const draft = document.querySelector('.compose__input');
    type(draft, '还没记下的事');
    const action = document.querySelector('.project__finish');
    const title = document.querySelector('.project__title');
    equal(action.getAttribute('role'), 'checkbox');
    equal(action.getAttribute('aria-checked'), 'false');
    assert(action.getAttribute('aria-label').includes('及其子事线'));
    assert(action.getBoundingClientRect().right <= title.getBoundingClientRect().left);
    assert(action.offsetWidth >= 44 && action.offsetHeight >= 44);
    equal(getComputedStyle(action.querySelector('.project__ring')).borderRadius, '50%');
    action.click();
    await waitFor(() => document.querySelector('.overview-empty'));
    equal(action.getAttribute('aria-checked'), 'true');
    assert(!document.querySelector('.sheet'));
    equal(repo.getThread(a.id).status, 'done');
    assert(!repo.getTodo(todo.id).done && !repo.listTodos().length);
    equal(document.querySelector('.day-brief').textContent, '');
    const shortcut = document.querySelector('.home-switch');
    assert(!shortcut.hidden);
    shortcut.click();
    equal(document.querySelector('.home-filter').textContent, '已完结');
    assert(!document.querySelector('.project__finish'));
    assert(document.querySelector('.project__circle .project__ring'));
    shortcut.click();
    button(document.querySelector('.toast:not(.is-out)'), '撤销').click();
    await waitFor(() => document.querySelector('.project__finish'));
    equal(repo.getThread(p.id).status, 'waiting');
    equal(repo.getThread(a.id).waiting_since, a.waiting_since);
    equal(repo.getThread(b.id).updated_at, b.updated_at);
    equal(document.querySelector('.day-brief').textContent, '1 项今天到期');
    equal(draft.value, '还没记下的事');
    type(draft, '');
  });
  await test('多选后整批完结再撤销，跳过原先已完结的事项，保留进展、待办和附件', async () => {
    const p = await thread('筹备工作');
    const a = await repo.createThread({ title: '联系讲者', parent_id: p.id });
    const b = await repo.createThread({ title: '等反馈', status: 'waiting' });
    const old = await repo.createThread({ title: '上期安排', status: 'done' });
    const note = await repo.recordEntry({ content: '进展', threadIds: [a.id, b.id], attachments: [{ name: '清单.txt', blob: new Blob(['清单']) }] });
    const since = repo.getThread(b.id).waiting_since;
    const task = await repo.addTodo(p.id, '提醒报名');
    mount(home());
    chooseHomeFilter('all');
    button(document, '多选').click();
    const finish = button(document, '完结所选');
    assert(finish.disabled && !document.querySelector('.project__finish'));
    document.querySelector(`.project[data-thread-id="${old.id}"] .project__choice`).click();
    assert(finish.disabled);
    button(document, '全选').click();
    assert(!finish.disabled && button(document, '合并事项').disabled);
    finish.click(); finish.click();
    await waitFor(() => finish.closest('[hidden]'));
    assert(!repo.listThreads().length && !document.querySelector('.sheet'));
    equal(repo.getThread(a.id).status, 'done');
    equal(repo.getThread(old.id).updated_at, old.updated_at);
    const notice = document.querySelector('.toast:not(.is-out)');
    assert(notice.textContent.includes('2 件事项及 1 条子事线'));
    button(notice, '撤销').click();
    await waitFor(() => document.querySelectorAll('.project__finish').length === 2);
    await repo.load();
    equal([p, a, b, old].map(t => repo.getThread(t.id).status), ['active', 'active', 'waiting', 'done']);
    equal(repo.getThread(b.id).waiting_since, since);
    equal(repo.getTodo(task.id), task);
    const entry = repo.entriesOfThread(a.id)[0];
    equal(entry.id, note.id);
    equal(await entry.attachments[0].blob.text(), '清单');
  });
  await test('跨筛选完结提示未显示的事项，可以取消并保留选择', async () => {
    const a = await thread('当前工作');
    const b = await repo.createThread({ title: '回复邮件', status: 'waiting' });
    mount(home());
    button(document, '多选').click();
    button(document, '全选').click();
    chooseHomeFilter('waiting');
    const finish = button(document, '完结所选');
    finish.click();
    const dialog = document.querySelector('.sheet');
    assert(dialog.textContent.includes(a.title));
    button(dialog, '取消').click();
    equal(repo.getThread(b.id).status, 'waiting');
    equal(repo.getThread(a.id).status, 'active');
    assert(document.querySelector('.project__choice[aria-checked=true]'));
    finish.click();
    button(document.querySelector('.sheet'), '确认完结').click();
    await waitFor(() => !repo.listThreads().length);
  });
  await test('批量完结写入失败保留勾选，重试成功后撤销不覆盖后续修改', async () => {
    const a = await thread('甲');
    const b = await thread('乙');
    await rejects(() => repo.completeThreads([a.id, b.id + 1]), '移除');
    mount(home());
    button(document, '多选').click();
    button(document, '全选').click();
    const finish = button(document, '完结所选');
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'threads' && args[0].id === b.id) throw new Error('模拟完结失败');
      return original.apply(this, args);
    };
    try {
      finish.click();
      await waitFor(() => document.querySelector('.toast')?.textContent.includes('模拟完结失败') && !document.querySelector('.home-projects').inert);
      equal((await db.getAll('threads')).map(t => t.status), ['active', 'active']);
      equal(document.querySelectorAll('.project[data-picked=true]').length, 2);
    } finally { IDBObjectStore.prototype.put = original; }
    finish.click();
    await waitFor(() => !!finish.closest('[hidden]'));
    await repo.updateThread(b.id, { title: '乙已更新' });
    button(document.querySelector('.toast:not(.is-out)'), '撤销').click();
    await waitFor(() => document.querySelector('.toast')?.textContent.includes('未撤销完结'));
    await repo.load();
    equal(repo.getThread(a.id).status, 'done');
    equal(repo.getThread(b.id).title, '乙已更新');
  });
  await test('批量解析保留小数，去序号及批内重复', () => {
    equal(parseTitles('1. 甲\n（2）乙\n- 丙\n甲\n1.5 万\n5．订票\n１．５ 万\n——'), ['甲', '乙', '丙', '1.5 万', '订票', '１．５ 万', '——']);
  });
  await test('批量建立保持输入顺序，并跳过已有标题', async () => {
    await thread('已有');
    const result = await repo.createThreads(['甲', '乙', '丙', '已有', '甲']);
    equal(result.created.map((t) => t.title), ['甲', '乙', '丙']); equal(result.duplicates, 2);
    equal(repo.listThreads().filter((t) => ['甲','乙','丙'].includes(t.title)).map((t) => t.title), ['甲','乙','丙']);
  });
  await test('新建第三层分支会被拒绝', async () => {
    const p = await thread('主线'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    await rejects(() => repo.createThread({ title: '第三层', parent_id: c.id }), '两层'); equal(repo.dump().threads.length, 2);
  });
  await test('挂载不能成环，也不能把带分支的主线挂给别人', async () => {
    const p = await thread('主线'); const c = await repo.createThread({ title: '分支', parent_id: p.id }); const other = await thread('另一条');
    await rejects(() => repo.setParent(p.id, c.id), '两层'); await rejects(() => repo.setParent(p.id, p.id), '自己');
    await rejects(() => repo.setParent(p.id, other.id), '两层');
  });
  await test('从首页把独立事项合并成子事线，保留待办、进展和附件', async () => {
    const a = await repo.createThread({ title: '订场地', status: 'waiting', due_date: '2026-12-20', counterpart: '场地负责人' });
    const b = await thread('排节目'); await repo.updateThread(b.id, { status: 'done' });
    const separate = await thread('其他项目');
    const child = await repo.createThread({ title: '原有分支', parent_id: separate.id });
    const todo = await repo.addTodo(a.id, '等场地方回信', '2026-12-17');
    const progress = await repo.recordEntry({ content: '已发场地邮件', threadIds: [a.id, b.id], attachments: [{ name: '场地.txt', blob: new Blob(['内容']) }] });
    const file = await repo.addAttachment({ threadId: b.id, name: '节目单.txt', blob: new Blob(['节目']) });
    const before = repo.getThread(a.id);
    mount(await home());
    assert(button(document, '合并事项').closest('[hidden]'));
    button(document, '多选').click();
    assert(!document.querySelector(`[data-thread-id="${child.id}"]`));
    const pick = (id) => document.querySelector(`.project[data-thread-id="${id}"] [role="checkbox"]`).click();
    pick(a.id);
    const merge = button(document, '合并事项');
    assert(merge.disabled);
    chooseHomeFilter('done');
    assert(document.querySelector('.home-batch-actions [role="status"]').textContent.includes('1 件未显示'));
    pick(b.id);
    chooseHomeFilter('all');
    pick(separate.id); assert(merge.disabled);
    pick(separate.id); assert(!merge.disabled);
    merge.click();
    let dialog = document.querySelector('.sheet');
    equal([...dialog.querySelectorAll('.merge-preview li')].map((row) => row.textContent), [a.title, b.title]);
    button(dialog, '取消').click();
    assert(!merge.disabled && !repo.parentOf(a.id));
    merge.click();
    dialog = document.querySelector('.sheet');
    type(dialog.querySelector('input'), '  活动筹备  ');
    button(dialog, '确认合并').click();
    await waitFor(() => button(document, '活动筹备'));
    const group = repo.parentOf(a.id);
    equal(repo.parentOf(b.id).id, group.id);
    equal([...document.querySelectorAll('.project__title')].map((row) => row.textContent).sort(), ['其他项目', '活动筹备']);
    equal(document.activeElement.textContent, '活动筹备');
    equal(repo.getThread(group.id).status, 'waiting');
    equal(repo.getThread(group.id).open_todos, 1);
    equal(repo.getThread(group.id).entry_count, 1);
    equal(repo.getThread(a.id).waiting_since, before.waiting_since);
    equal(repo.getThread(a.id).due_date, before.due_date);
    equal(repo.getThread(a.id).counterpart, before.counterpart);
    equal(repo.getThread(b.id).status, 'done');
    equal(repo.todosOfThread(a.id)[0], todo);
    equal(repo.entriesOfThread(group.id, { includeChildren: true })[0].id, progress.id);
    equal(await repo.entriesOfThread(a.id)[0].attachments[0].blob.text(), '内容');
    equal(repo.attachmentsOfThread(b.id)[0].id, file.id);
    destroyDetail(); mount(await detail({ params: [String(group.id)] }));
    equal([...document.querySelectorAll('.work-lane')].map((row) => row.getAttribute('aria-label')), [a.title, b.title]);
  });
  await test('事项合并在写入前重新校验层级，失败时不留下半成品', async () => {
    const a = await thread('甲'); const b = await thread('乙');
    await rejects(() => repo.mergeThreads({ title: '合并甲', threadIds: [a.id, a.id] }), '两件');
    const child = await repo.createThread({ title: '子事线', parent_id: b.id });
    await rejects(() => repo.mergeThreads({ title: '合并甲乙', threadIds: [a.id, b.id] }), '已有子事线');
    await rejects(() => repo.mergeThreads({ title: '合并甲乙', threadIds: [a.id, child.id] }), '已是子事线');
    equal((await db.getAll('threads')).length, 3);
    await repo.setParent(child.id, null);
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'threads' && args[0].id === b.id) throw new DOMException('模拟合并写入失败', 'UnknownError');
      return original.apply(this, args);
    };
    try { await rejects(() => repo.mergeThreads({ title: '合并甲乙', threadIds: [a.id, b.id] }), '模拟合并写入失败'); }
    finally { IDBObjectStore.prototype.put = original; }
    const rows = await db.getAll('threads');
    equal(rows.map((row) => row.id), [a.id, b.id, child.id]);
    assert(rows.every((row) => !row.parent_id));
  });
  await test('父子共享记录只统计一次，分支状态正确汇总', async () => {
    const p = await thread('主线'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    await repo.recordEntry({ content: '共同进展', threadIds: [p.id, c.id, c.id] });
    equal(repo.getThread(p.id).entry_count, 1); equal(repo.dump().links.length, 2);
    await repo.updateThread(c.id, { status: 'waiting' }); equal(repo.getThread(p.id).status, 'waiting');
    const since = repo.getThread(c.id).waiting_since;
    const closed = await repo.completeThread(p.id); equal(repo.getThread(p.id).status, 'done'); equal(repo.getThread(c.id).status, 'done');
    await repo.undoCompleteThread(closed); equal(repo.getThread(p.id).status, 'waiting'); equal(repo.getThread(c.id).waiting_since, since);
  });
  await test('补记及修改发生时间后重新排序', async () => {
    const t = await thread();
    const recent = await repo.recordEntry({ content: '新', threadIds: [t.id], occurredAt: '2026-11-12T01:00:00Z' });
    const old = await repo.recordEntry({ content: '旧', threadIds: [t.id], occurredAt: '2026-11-10T01:00:00Z' });
    equal(repo.entriesOfThread(t.id).map((e) => e.id), [recent.id, old.id]);
    await repo.updateEntry(old.id, { occurred_at: '2026-11-13T01:00:00Z' });
    equal(repo.getThread(t.id).last_entry.id, old.id);
  });
  await test('刚切到等待不会因为旧记录立刻催办，补记不会重置等待', async () => {
    const t = await thread(); await repo.recordEntry({ content: '旧消息', threadIds: [t.id], occurredAt: '2020-01-01T00:00:00Z' });
    await repo.updateThread(t.id, { status: 'waiting' }); const since = repo.getThread(t.id).waiting_since;
    assert(!repo.attentionItems().some((i) => i.reason === '该催一下'));
    await repo.recordEntry({ content: '补记', threadIds: [t.id], occurredAt: '2020-01-02T00:00:00Z' });
    equal(repo.getThread(t.id).waiting_since, since);
  });
  await test('首页一次删除多个事项，保留进展和附件；出错时全部保留', async () => {
    const p = await thread('主线'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    const other = await thread('另一件事'); const keep = await thread('保留的事');
    await repo.addTodo(p.id, '主线待办'); await repo.addTodo(c.id, '分支待办');
    const archived = await repo.recordEntry({ content: '所选事项共用记录', threadIds: [p.id, c.id, other.id],
      attachments: [{ name: '随记录保留.txt', blob: new Blob(['附件']) }] });
    await repo.addAttachment({ threadId: p.id, name: '事项专属.txt', blob: new Blob(['事项']) });
    await repo.addAttachment({ threadId: c.id, entryId: archived.id, name: '随记录转移.txt', blob: new Blob(['记录']) });
    const shared = await repo.recordEntry({ content: '跨事项记录', threadIds: [c.id, other.id, keep.id] });
    mount(await home());
    button(document, '多选').click();
    button(document, '全选').click();
    equal(document.querySelectorAll('.project [aria-checked="true"]').length, 3);
    button(document, '取消全选').click();
    const remove = button(document, '删除所选');
    assert(remove.disabled);
    for (const thread of [p, other]) document.querySelector(`.project[data-thread-id="${thread.id}"] [role="checkbox"]`).click();
    remove.click();
    const dialog = document.querySelector('.sheet');
    assert(dialog.textContent.includes('删除所选的 2 件事项'));
    assert(dialog.textContent.includes('「主线」、「另一件事」'));
    assert(dialog.textContent.includes('1 条子事线、2 项待办、1 个事项附件'));
    assert(dialog.textContent.includes('1 条进展'));
    button(dialog, '取消').click(); assert(repo.getThread(p.id) && repo.getThread(c.id) && repo.getThread(other.id));
    remove.click();
    const original = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (...args) {
      if (this.name === 'threads' && args[0] === other.id) throw new DOMException('模拟删除失败', 'UnknownError');
      return original.apply(this, args);
    };
    try {
      button(document.querySelector('.sheet'), '删除').click();
      await waitFor(() => document.querySelector('.sheet .form-error')?.textContent.includes('模拟删除失败'));
      equal((await db.getAll('threads')).length, 4); equal(repo.inboxCount(), 0);
    } finally { IDBObjectStore.prototype.delete = original; }
    button(document.querySelector('.sheet'), '删除').click();
    await waitFor(() => remove.closest('[hidden]'));
    equal(repo.listThreads().map((t) => t.id), [keep.id]);
    assert(!repo.getThread(c.id)); equal(repo.dump().todos, []);
    equal(repo.inboxEntries().map((entry) => entry.id), [archived.id]);
    equal(repo.inboxEntries()[0].attachments.map((a) => a.file_name), ['随记录保留.txt', '随记录转移.txt']);
    equal(repo.entriesOfThread(keep.id)[0].id, shared.id);
    await prepareBackup(await serializeBackup(repo.dump({ includeBlobs: true })));
  });
  await test('多归属记录摘掉一路后不误报回收件箱', async () => {
    const a = await thread('甲'); const b = await thread('乙');
    const e = await repo.recordEntry({ content: '共同进展', threadIds: [a.id,b.id] });
    equal((await repo.detachEntry(e.id, a.id)).inbox, false); equal(repo.inboxCount(), 0);
    equal((await repo.detachEntry(e.id, b.id)).inbox, true); equal(repo.inboxCount(), 1);
  });
  await test('批量归类遇到无效目标时整批不变', async () => {
    const e = await repo.recordEntry({ content: '未归类' });
    await rejects(() => repo.attachEntries([e.id], [9999]), '不在了'); equal(repo.inboxCount(), 1); equal(repo.dump().links.length, 0);
  });
  await test('已完结事线可搜索，附件名也能搜索', async () => {
    const t = await thread('归档合同'); await repo.updateThread(t.id, { status: 'done' });
    await repo.recordEntry({ content: '', threadIds: [t.id], attachments: [{ name: '签字版本.txt', blob: new Blob(['附件']) }] });
    equal(repo.searchThreads('合同', 20, { includeDone: true }).length, 1); equal(repo.searchEntries('签字').length, 1);
  });
  await test('待办日期可修改，已完结的事不再产生待办催办', async () => {
    const t = await thread(); const todo = await repo.addTodo(t.id, '待办', '2020-01-01');
    equal(repo.attentionItems()[0].reason, '待办逾期');
    await repo.updateTodo(todo.id, { due_date: repo.todayYmd(), title: '改过的待办' });
    equal(repo.todosOfThread(t.id)[0].title, '改过的待办');
    await repo.updateThread(t.id, { status: 'done' }); equal(repo.dueTodos().length, 0);
  });
  await test('在办数量按主线的实际状态统计', async () => {
    const p = await thread('主线'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    equal((await repo.stats()).active, 1); await repo.updateThread(c.id, { status: 'done' }); equal((await repo.stats()).active, 0);
  });
  await test('同标签页并发建立不重复编号、不丢条目', async () => {
    const rows = await Promise.all(Array.from({ length: 12 }, (_, i) => thread(`并发 ${i}`)));
    equal(new Set(rows.map((r) => r.id)).size, 12); equal((await db.getAll('threads')).length, 12);
  });
  await test('删除后不复用编号，避免旧页面改到新记录', async () => {
    const a = await thread('会删除'); await repo.deleteThread(a.id); const b = await thread('新建');
    assert(b.id > a.id);
    const e = await repo.recordEntry({ content: '旧记录' }); await repo.deleteEntry(e.id);
    const f = await repo.recordEntry({ content: '新记录' }); assert(f.id > e.id);
  });
  await test('两个独立内存实例并发写入不覆盖彼此', async () => {
    const other = await import('../src/repo.js?second-instance'); await other.load();
    const rows = await Promise.all(Array.from({length:8}, (_,i) => (i % 2 ? other : repo).createThread({title:`并发实例 ${i}`})));
    equal(new Set(rows.map((r) => r.id)).size,8); equal((await db.getAll('threads')).length,8);
  });
  await test('弹窗键盘焦点限制在弹窗内，关闭后返回触发处', async () => {
    const trigger = document.createElement('button'); trigger.textContent = '打开'; mount(trigger); trigger.focus();
    const result = promptDialog({title:'焦点测试'}); await waitFor(() => document.activeElement?.tagName === 'INPUT');
    assert(document.getElementById('app').inert);
    const close = document.querySelector('.sheet button[aria-label="关闭"]'); close.focus();
    close.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));
    equal(document.activeElement.textContent, '确定');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    equal(await result,null); assert(!document.getElementById('app').inert); assert(document.activeElement === trigger);
  });
  await test('无效附件不会留下半条记录或关联', async () => {
    const t = await thread();
    await rejects(() => repo.recordEntry({ content: '不可部分保存', threadIds: [t.id], attachments: [{ blob: null }] }), '附件');
    equal(recordCount(), 0); equal((await db.getAll('entries')).length, 0); equal((await db.getAll('links')).length, 0);
  });
  await test('写入配额错误时所有表回滚，内存也不显示假成功', async () => {
    const t = await thread(); const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'attachments') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try { await rejects(() => repo.recordEntry({ content: '失败记录', threadIds: [t.id], attachments: [{ blob: new Blob(['x']) }] }), '空间不足'); }
    finally { IDBObjectStore.prototype.put = original; }
    equal(recordCount(), 0); equal((await db.getAll('entries')).length, 0); equal((await db.getAll('links')).length, 0);
  });
  await test('附件写完后正文保存失败，附件一同回滚，随后可以重试', async () => {
    const owner = await thread();
    const original = IDBObjectStore.prototype.put;
    const writes = [];
    const draft = { content: '原始草稿', threadIds: [owner.id],
      attachments: ['甲', '乙'].map(name => ({ name: name + '.txt', blob: new Blob([name]) })) };
    IDBObjectStore.prototype.put = function (...args) {
      writes.push(this.name);
      if (this.name === 'entries') throw new DOMException('quota', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try { await rejects(() => repo.recordEntry(draft), '空间不足'); }
    finally { IDBObjectStore.prototype.put = original; }
    equal(writes.slice(0, 2), ['attachments', 'attachments']);
    equal((await db.getAll('attachments')).length, 0);
    equal((await db.getAll('entries')).length, 0);
    await repo.recordEntry(draft);
    await repo.load();
    const [saved] = repo.entriesOfThread(owner.id);
    equal(saved.content, draft.content);
    equal(await Promise.all(saved.attachments.map(a => a.blob.text())), ['甲', '乙']);
  });
  await test('请求成功但事务随后取消，不能报保存成功', async () => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { const request = original.apply(this, args); if (this.name === 'entries') request.addEventListener('success', () => this.transaction.abort()); return request; };
    try { await rejects(() => repo.recordEntry({ content: '事务取消' })); }
    finally { IDBObjectStore.prototype.put = original; }
    equal(recordCount(), 0); equal((await db.getAll('entries')).length, 0);
  });
  await test('完整备份可恢复附件原始字节', async () => {
    const t = await thread(); const bytes = new Uint8Array([0,1,127,128,254,255]);
    await repo.recordEntry({ content: '带附件', threadIds: [t.id], attachments: [{ name: 'sample.bin', blob: new Blob([bytes]) }] });
    const backup = await serializeBackup(repo.dump({ includeBlobs: true }));
    await repo.restore(backup); const restored = repo.entriesOfThread(t.id)[0].attachments[0];
    equal([...new Uint8Array(await restored.blob.arrayBuffer())], [...bytes]);
  });
  await test('旧版文字备份仍能恢复，并标识缺失的附件', async () => {
    const t = await thread(); await repo.recordEntry({ content: '', threadIds: [t.id], attachments: [{ name: 'old.txt', blob: new Blob(['旧附件']) }] });
    const legacy = repo.dump(); await repo.restore(legacy);
    equal((await repo.stats()).missingAttachments, 1); equal((await repo.stats()).attachmentBytes, 0);
  });
  await test('错误、残缺、重复编号的备份不会清空原数据', async () => {
    await thread('保留'); const existing = repo.dump();
    await rejects(() => repo.restore({ app: 'other' }), '不是事线');
    await rejects(() => repo.restore({ app: 'shixian', threads: [] }), '不完整');
    await rejects(() => repo.restore({ ...existing, threads: [...existing.threads, existing.threads[0]] }), '重复');
    equal(repo.listThreads()[0].title, '保留'); equal((await db.getAll('threads')).length, 1);
  });
  await test('损坏附件和无效日期的备份会在写入前拒绝', async () => {
    const t = await thread(); await repo.recordEntry({ content: '附件', attachments: [{ name: 'x', blob: new Blob(['x']) }] });
    const snapshot = await serializeBackup(repo.dump({ includeBlobs: true }));
    snapshot.attachments[0].data_base64 = '!!!!'; await rejects(() => repo.restore(snapshot), '编码');
    const badDate = repo.dump(); badDate.threads = [{ ...badDate.threads[0], due_date: '2026-02-30' }];
    await rejects(() => repo.restore(badDate), '日期'); equal(repo.getThread(t.id).title, '测试事线');
  });
  await test('覆盖恢复写入失败会保留旧库', async () => {
    const t = await thread('原库'); const snapshot = repo.dump(); snapshot.threads = [{ ...snapshot.threads[0], title: '新库' }];
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'threads') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try { await rejects(() => repo.restore(snapshot), '空间不足'); } finally { IDBObjectStore.prototype.put = original; }
    equal(repo.getThread(t.id).title, '原库'); equal((await db.getAll('threads'))[0].title, '原库');
  });
  await test('中文候选词确认不会提交新建弹窗', async () => {
    const pending = promptDialog({ title: '输入法测试' }); const input = document.querySelector('.sheet input');
    type(input, '中文'); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    assert(document.querySelector('.sheet')); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    equal(await pending, '中文');
  });
  await test('详情录入回车换行，快捷键重复提交只保存一次', async () => {
    const t = await thread(); mount(await detail({ params: [String(t.id), 'records'] }));
    const input = document.querySelector('.compose--detail textarea'); type(input, '不会误发');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); equal(recordCount(), 0);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })); equal(recordCount(), 0);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await waitFor(() => recordCount() === 1); await waitFor(() => input.value === ''); equal(recordCount(), 1);
  });
  await test('首页无需弹窗即可写，切页保留草稿，直接保存到收件箱', async () => {
    mount(await home()); const input = document.querySelector('.compose--home textarea');
    assert(input && !document.querySelector('.sheet'));
    type(input, '还没写完的消息');
    mount(await inbox()); mount(await home());
    const next = document.querySelector('.compose--home textarea');
    equal(next.value, '还没写完的消息');
    button(document, '存为进展').click();
    await waitFor(() => next.value === '');
    equal(repo.inboxEntries()[0].content, '还没写完的消息');
    equal(document.querySelector('.home-nav a[href="#/inbox"]').getAttribute('aria-label'), '收件箱，1 条待归类');
  });
  await test('首页输入框失焦后，点中下方事项前不会因为工具栏收起而移位', async () => {
    await thread('样例项目');
    mount(await home());
    const input = document.querySelector('.compose--home textarea');
    const item = document.querySelector('.project h2 button');
    const toolbar = document.querySelector('.compose--home .compose__bar');
    assert(!toolbar.offsetHeight);
    input.focus({ preventScroll: true });
    assert(toolbar.offsetHeight > 0);
    const before = item.getBoundingClientRect().top;
    item.focus({ preventScroll: true });
    equal(item.getBoundingClientRect().top, before);
    document.querySelector('.project').click();
    assert(!toolbar.offsetHeight);
  });

  await test('首页可把已输入的文字存为独立待办，支持截止日、备份和勾选', async () => {
    mount(await home());
    const input = document.querySelector('.compose--home textarea');
    const actions = document.querySelector('.compose__actions');
    assert(input.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert(!button(document, '记待办') && !button(document, '记进展'));
    type(input, '要记英语单词');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    equal(document.activeElement, button(actions, '存为进展'));
    equal(recordCount(), 0);
    equal(input.value, '要记英语单词');
    button(document, '截止日').click();
    type(document.querySelector('.sheet input[type="date"]'), repo.todayYmd());
    button(document.querySelector('.sheet'), '确定').click();
    button(actions, '存为待办').click();
    const list = document.querySelector('.home-todos');
    await waitFor(() => !!list.querySelector('[role="checkbox"]'));
    equal(recordCount(), 0); equal(repo.listThreads().length, 0);
    const backup = await serializeBackup(repo.dump({ includeBlobs: true }));
    await repo.restore(backup);
    equal(repo.todosOfThread(null).map((todo) => [todo.title, todo.due_date]), [['要记英语单词', repo.todayYmd()]]);
    list.querySelector('[role="checkbox"]').click();
    await waitFor(() => !!list.querySelector('.todo[data-done="true"]'));
    assert(!list.querySelector('h2'));
    assert(!list.querySelector('details').open);
  });
  await test('首页可只把待办归到一个子事线，进展仍可独立记入收件箱', async () => {
    const parent = await thread('总事项');
    const child = await repo.createThread({ title: '子事线', parent_id: parent.id });
    mount(await home());
    const input = document.querySelector('.compose--home textarea');
    type(input, '确认负责人');
    button(document, '归到事项').click();
    document.querySelector(`[data-choice-key="thread:${parent.id}"]`).click();
    document.querySelector(`[data-choice-key="thread:${child.id}"]`).click();
    button(document.querySelector('.sheet'), '选中 2 条事线').click();
    await waitFor(() => document.querySelectorAll('.compose__chosen .chip').length === 2);
    button(document, '存为待办').click();
    button(document.querySelector('.sheet'), '取消').click();
    await waitFor(() => !button(document, '存为待办').disabled);
    equal(input.value, '确认负责人');
    button(document, '存为待办').click();
    document.querySelector(`[data-choice-key="thread:${child.id}"]`).click();
    button(document.querySelector('.sheet'), '确认归属').click();
    await waitFor(() => input.value === '');
    equal(repo.todosOfThread(child.id).map((todo) => todo.title), ['确认负责人']);
    equal(repo.todosOfThread(parent.id), []);
    equal(repo.todosOfThread(null), []);
    equal(document.querySelectorAll('.project').length, 1);
    type(input, '负责人已回复');
    button(document, '存为进展').click();
    await waitFor(() => input.value === '');
    equal(repo.inboxEntries().map((entry) => entry.content), ['负责人已回复']);
  });
  await test('纯图片在收件箱有可点开的预览', async () => {
    const blob = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l6kAAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], { type: 'image/png' });
    await repo.recordEntry({ content: '', attachments: [{ name: '截图.png', blob }] }); mount(await inbox());
    assert(document.querySelector('button[aria-label="查看图片：截图.png"]'));
    assert(!document.querySelector('.thread--inbox .inbox-text'));
  });
  await test('附件保存失败时保留输入和文件，重试只生成一条记录', async () => {
    const { node } = composerCard(); mount(node); const input = node.querySelector('textarea'); type(input, '保存失败后继续');
    const clipboard = new DataTransfer(); clipboard.items.add(new File(['附件内容'], '验收.txt', { type: 'text/plain' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true }));
    await waitFor(() => !!node.querySelector('.tray__item') && !node.querySelector('.tray__item.is-busy'));
    const saveProgress = button(node, '存为进展');
    assert(button(node, '存为待办').disabled);
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'attachments') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try {
      saveProgress.click(); await waitFor(() => !saveProgress.disabled);
      equal(input.value, '保存失败后继续'); assert(node.querySelector('.tray__item')); equal(recordCount(), 0);
    } finally { IDBObjectStore.prototype.put = original; }
    saveProgress.click(); await waitFor(() => input.value === '');
    equal(recordCount(), 1); equal(repo.inboxEntries()[0].attachments.length, 1);
  });
  await test('总览按截止日和时段排列，勾选后聚焦下一行，展开原文不改动待办', async () => {
    const t = await thread();
    const today = repo.todayYmd();
    const late = await repo.addTodo(t.id, '11:00–12:00｜核对展品', today);
    const next = await repo.addTodo(t.id, '布展｜9：00 至 10：00 校对海报。请逐项检查标点、尺寸和字体。', today);
    const first = await repo.addTodo(t.id, '08:00-08:30 | 领取物料', today);
    const due = await repo.addTodo(t.id, '18:00 前交稿', today);
    const tomorrow = await repo.addTodo(t.id, '整理照片', repo.addDays(today, 1));
    const undated = await repo.addTodo(t.id, '联系印刷店');
    const note = '清单已确认\n\n第二批展品已到，先检查外包装，再签收。';
    await repo.recordEntry({ content: note, threadIds: [t.id] });
    mount(await detail({ params: [String(t.id)] }));
    const overview = () => document.querySelector('.leaf-overview');
    const row = (todo) => overview().querySelector(`[data-todo-id="${todo.id}"]`);
    const text = (todo) => row(todo).querySelector('.todo__text');
    equal([...overview().querySelectorAll('h2')].map(h => h.textContent), ['今天', '明天', '未定日期']);
    equal([...overview().querySelectorAll('.todo')].map(r => Number(r.dataset.todoId)),
      [first, next, late, due, tomorrow, undated].map(item => item.id));
    assert(!overview().querySelector('.todo__due'));
    equal(text(due).textContent, due.title);
    equal(text(next).querySelector('.agenda-time').textContent, '09:00–10:00');
    assert(!text(next).textContent.includes('标点'));
    text(next).click();
    equal(text(next).textContent, next.title);
    assert(!repo.getTodo(next.id).done);
    const progress = () => overview().querySelector('.latest-context');
    assert(!progress().open && !progress().querySelector('summary').textContent.includes('第二批'));
    progress().querySelector('summary').click();
    equal(progress().querySelector('.latest-context__text').textContent, note);
    row(first).querySelector('[role="checkbox"]').click();
    await waitFor(() => row(first).dataset.done === 'true');
    assert(document.activeElement === row(next).querySelector('[role="checkbox"]'));
    assert(progress().open);
    equal(text(next).textContent, next.title);
    text(next).click();
    equal(text(next).getAttribute('aria-expanded'), 'false');
    button(document, '编辑事项').click();
    equal(text(next).textContent, next.title);
    equal(repo.getTodo(next.id).title, next.title);
  });
  await test('总览保留逾期提醒，异常时段、无日期和无进展的待办不产生多余信息', async () => {
    const t = await thread();
    const day = repo.addDays(repo.todayYmd(), -1);
    const todo = await repo.addTodo(t.id, '17:30–12:00｜再次确认时间', day);
    mount(await detail({ params: [String(t.id)] }));
    assert(document.querySelector('.agenda-day__label[data-tone="danger"]').textContent.includes('逾期'));
    equal(document.querySelector('.todo__text').textContent, todo.title);
    assert(!document.querySelector('.latest-context, .agenda-time'));
    destroyDetail();
    await repo.updateTodo(todo.id, { due_date: null });
    mount(await detail({ params: [String(t.id)] }));
    assert(!document.querySelector('.agenda-day__label'));
    equal(document.querySelector('.todo__text').textContent, todo.title);
  });
  await test('总览只预览少量待办和最近进展，定位与子事线详情仍能查看其余待办', async () => {
    const p = await thread('总项目');
    const c = await repo.createThread({ title: '流程', parent_id: p.id });
    await repo.addTodo(c.id, '出一版流程'); await repo.addTodo(c.id, '确认时长');
    const third = await repo.addTodo(c.id, '后续待办');
    await repo.recordEntry({ content: '先询问流程', threadIds: [c.id], occurredAt: '2026-11-10T01:00:00Z' });
    await repo.recordEntry({ content: '节目单已经确认', threadIds: [c.id], occurredAt: '2026-11-11T01:00:00Z' });
    await repo.recordEntry({ content: '主线的提醒', threadIds: [p.id], occurredAt: '2026-11-12T01:00:00Z' });
    mount(await detail({ params: [String(p.id)] }));
    equal(document.querySelectorAll('.work-todo').length, 2);
    assert(document.querySelector('.work-lane').textContent.includes('出一版流程'));
    equal(document.querySelector('.work-lane__note').textContent, '另有 1 项待办');
    assert(!document.querySelector(`[data-todo-id="${third.id}"]`));
    equal(document.querySelector('.work-latest__text').textContent, '节目单已经确认');
    equal([...document.querySelectorAll('.work-lane a[href]')].map((link) => link.hash), [`#/thread/${c.id}`]);
    equal(document.querySelectorAll('.task-meter').length, 1);
    equal(document.querySelector('.thread-head .task-meter').dataset.total, '3');
    assert(!document.querySelector('.tl-item')); assert(!document.querySelector('.dock'));
    assert(renderWorkMap(repo.getThread(p.id), { revealTodoId: third.id }).querySelector(`[data-todo-id="${third.id}"]`));
    destroyDetail(); mount(await detail({ params: [String(c.id)] }));
    equal(document.querySelector('.detail-page h1').textContent, '流程');
    equal(document.querySelector('.latest-context__text').textContent, '节目单已经确认');
    assert(!document.querySelector('.latest-context a[href], .latest-context button'));
    equal(document.querySelectorAll('.todo[data-done="false"]').length, 3);
    destroyDetail(); mount(await detail({ params: [String(p.id), 'records'] }));
    equal(document.querySelectorAll('.tl-item').length, 3);
    assert(!document.querySelector('.work-map'));
  });
  await test('总览勾选后收起已完成待办，撤销后恢复原项和完成数', async () => {
    const p = await thread('总项目'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    const todo = await repo.addTodo(c.id, '核对名单');
    mount(await detail({ params: [String(p.id)] }));
    document.querySelector('.work-todo [role="checkbox"]').click();
    await waitFor(() => document.querySelector('.thread-head .task-meter').dataset.done === '1');
    equal(repo.getThread(p.id).done_todos, 1); equal(repo.getThread(c.id).done_todos, 1);
    const completed = document.querySelector('.work-lane .work-completed');
    const summary = completed.querySelector('summary');
    assert(!completed.open);
    assert(!document.querySelector('.work-lane__note'));
    equal(document.activeElement, summary);
    summary.click();
    assert(completed.open);
    equal(completed.querySelector('[role="checkbox"]').getAttribute('aria-checked'), 'true');
    const confirmation = [...document.querySelectorAll('.toast:not(.is-out)')].find((node) => node.textContent.includes(`已完成「${todo.title}」`));
    assert(confirmation, '总览没有给出撤销提示');
    button(confirmation, '撤销').click();
    await waitFor(() => document.querySelector('.thread-head .task-meter').dataset.done === '0');
    equal(repo.todosOfThread(c.id).find((t) => t.id === todo.id).done, false);
    equal(document.activeElement.getAttribute('aria-label'), todo.title);
  });
  await test('首页用页内菜单筛选，等回复仍显示主事项', async () => {
    const p = await thread('混合状态项目');
    await repo.createThread({ title: '进行中的分支', parent_id: p.id });
    await repo.createThread({ title: '等待材料', parent_id: p.id, status: 'waiting' });
    mount(await home()); equal(repo.getThread(p.id).status, 'active');
    const trigger = document.querySelector('button.home-filter');
    const menu = menuFor(trigger);
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    assert(menu.hidden);
    trigger.focus();
    press('ArrowDown');
    equal(trigger.getAttribute('aria-expanded'), 'true');
    assert(document.activeElement === menu.querySelector('[aria-checked="true"]'));
    equal(document.activeElement.textContent, '在办事项');
    press('ArrowDown');
    equal(document.activeElement.textContent, '推进中');
    press('Escape');
    assert(menu.hidden);
    assert(document.activeElement === trigger);
    equal(trigger.textContent, '在办事项');

    trigger.click();
    document.querySelector('.overview-hero h1').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    assert(menu.hidden);
    chooseHomeFilter('waiting');
    assert(menu.hidden);
    assert(document.activeElement === trigger);
    equal(trigger.textContent, '等回复');
    equal(menu.querySelector('[aria-checked="true"]').value, 'waiting');
    equal(document.querySelector('.overview-hero__sub').textContent, '1 件有工作在等回复');
    equal(document.querySelectorAll('.project').length, 1);
    equal(document.querySelectorAll('.work-lane').length, 0);
    assert(document.querySelector('.project').textContent.includes('有工作在等回复'));
    assert(!document.getElementById('app').textContent.includes('等待材料'));
  });
  await test('首页直接切换事项状态，列表和统计跟随当前筛选更新', async () => {
    const standalone = await thread('订场地');
    await repo.addTodo(standalone.id, '确认场地费');
    const parent = await thread('活动');
    const child = await repo.createThread({ title: '排节目', parent_id: parent.id });
    mount(await home());

    const row = (id) => document.querySelector(`.project[data-thread-id="${id}"]`);
    const picker = () => row(standalone.id)?.querySelector('button.work-status--picker');
    const summary = () => document.querySelector('.overview-hero__sub').textContent;
    const route = location.hash;
    assert(!row(parent.id).querySelector('button.work-status--picker'));
    equal(picker().dataset.status, 'active');
    assert(!row(standalone.id).innerText.includes('推进中') && !row(standalone.id).innerText.includes('完结'));
    equal(summary(), '2 件在办 · 1 项待办');

    chooseMenuOption(picker(), 'waiting');
    await waitFor(() => picker()?.dataset.status === 'waiting' && !picker().hasAttribute('aria-busy'));
    equal(repo.getThread(standalone.id).status, 'waiting');
    assert(document.activeElement === picker());

    chooseMenuOption(picker(), 'done');
    await waitFor(() => !row(standalone.id));
    equal(repo.getThread(standalone.id).status, 'done');
    equal(repo.getThread(child.id).status, 'active');
    equal(summary(), '1 件在办 · 0 项待办');
    assert(document.activeElement === row(parent.id).querySelector('button.project__title'));
    equal(location.hash, route);

    chooseHomeFilter('done');
    assert(picker().closest('.project__circle'));
    assert(!row(standalone.id).innerText.includes('已完结'));
    button(document, '多选').click();
    assert(!picker());
    assert(!row(standalone.id).querySelector('.project__circle'));
    assert(row(standalone.id).querySelector('.project__choice'));
    assert(button(document, '完结所选').disabled);
  });
  await test('在进展记录页切换子事线状态，保存失败保留状态和草稿', async () => {
    const parent = await thread('主事项');
    const child = await repo.createThread({ title: '票数统计', parent_id: parent.id });
    await repo.recordEntry({ content: '已收集两组票数', threadIds: [child.id] });
    mount(await detail({ params: [String(child.id), 'records'] }));
    const status = () => document.querySelector('.thread-head button.work-status--picker');
    const draft = () => document.querySelector('.compose--detail textarea');
    const trigger = status();
    equal(trigger.textContent, '推进中');
    equal([...menuFor(trigger).querySelectorAll('[role="menuitemradio"]')].map((option) => option.textContent),
      ['推进中', '等回复', '已完结']);
    type(draft(), '待补的票数');

    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'threads') throw new DOMException('quota', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try {
      chooseMenuOption(trigger, 'waiting');
      equal(trigger.textContent, '推进中');
      await waitFor(() => !trigger.hasAttribute('aria-busy'));
      equal(repo.getThread(child.id).status, 'active');
      equal(status().textContent, '推进中');
      equal(draft().value, '待补的票数');
      assert([...document.querySelectorAll('.toast')].some((notice) => notice.textContent.includes('空间不足')));
    } finally { IDBObjectStore.prototype.put = original; }

    chooseMenuOption(status(), 'waiting');
    await waitFor(() => status()?.textContent === '等回复');
    equal(repo.getThread(parent.id).status, 'waiting');
    equal(draft().value, '待补的票数');
    equal(document.querySelector('.detail-tabs [aria-pressed="true"]').textContent, '进展');
    assert(document.activeElement === status());
    assert(document.querySelector('.thread-head__meta').textContent.includes('今天开始等'));
    assert(document.querySelector('.tl-item').textContent.includes('已收集两组票数'));

    await rejects(() => repo.updateThread(parent.id, { status: 'done' }), '子事线汇总');
    destroyDetail();
    mount(await detail({ params: [String(parent.id)] }));
    assert(!status());
    equal(document.querySelector('.thread-head .work-status').textContent, '等回复');
  });
  await test('改名同步预览标题，完成编辑保存，失败保留输入并可重试', async () => {
    const t = await thread('原事项名称');
    mount(await detail({ params: [String(t.id)] }));
    button(document, '编辑事项').click();
    assert(!button(document, '保存基本信息'));
    type(document.querySelector('[aria-label="事项名称"]'), '');
    button(document, '完成编辑').click();
    await waitFor(() => document.querySelector('.detail-editor .form-error')?.textContent.includes('请填写事项名称'));
    equal(document.querySelector('.detail-page').dataset.editing, 'true');
    type(document.querySelector('[aria-label="事项名称"]'), '修改后的事项');
    equal(document.querySelector('.detail-page h1').textContent, '修改后的事项');
    equal(repo.getThread(t.id).title, '原事项名称');
    equal(document.querySelector('.detail-editor__status').textContent, '基本信息尚未保存，完成编辑时保存');
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'threads') throw new DOMException('quota', 'QuotaExceededError');
      return original.apply(this, args);
    };
    try {
      button(document, '完成编辑').click();
      await waitFor(() => document.querySelector('.detail-editor .form-error')?.textContent.includes('空间不足'));
      equal(document.querySelector('.detail-page').dataset.editing, 'true');
      equal(document.querySelector('[aria-label="事项名称"]').value, '修改后的事项');
      equal(repo.getThread(t.id).title, '原事项名称');
    } finally { IDBObjectStore.prototype.put = original; }
    button(document, '完成编辑').click();
    await waitFor(() => document.querySelector('.detail-page').dataset.editing === 'false');
    equal(repo.getThread(t.id).title, '修改后的事项');
    equal(document.querySelector('.detail-page h1').textContent, '修改后的事项');
    mount(await home());
    equal(document.querySelector('.project__title').textContent, '修改后的事项');
    equal(document.querySelector('.home-schedule-link').textContent, '安排表');
  });
  await test('返回未保存的基本信息自动恢复编辑，已提交的同值草稿不反复出现', async () => {
    const t = await thread('原名称');
    mount(await detail({ params: [String(t.id)] }));
    button(document, '编辑事项').click();
    type(document.querySelector('[aria-label="事项名称"]'), '恢复的名称');
    destroyDetail(); mount(await home());
    mount(await detail({ params: [String(t.id)] }));
    equal(document.querySelector('.detail-page').dataset.editing, 'true');
    equal(document.querySelector('[aria-label="事项名称"]').value, '恢复的名称');
    destroyDetail(); mount(await home());
    // 模拟服务端提交成功、但旧页面没收到保存结果后重新打开。
    await repo.updateThread(t.id, { title: '恢复的名称' });
    mount(await detail({ params: [String(t.id)] }));
    equal(document.querySelector('.detail-page').dataset.editing, 'false');
    equal(document.querySelector('.detail-page h1').textContent, '恢复的名称');
  });
  await test('页内改分支状态保留基本信息草稿，整件完结直接进入确认', async () => {
    const p = await thread('项目'); const c = await repo.createThread({ title: '唯一分支', parent_id: p.id });
    mount(await detail({ params: [String(p.id)] }));
    button(document, '编辑事项').click();
    type(document.querySelector('.detail-editor [aria-label="事项名称"]'), '更新的项目');
    type(document.querySelector('.detail-editor [aria-label="截止日"]'), '2026-12-20');
    type(document.querySelector('.detail-editor [aria-label="相关人"]'), '联络同事');
    button(document.querySelector('.work-lane'), '等回复').click();
    await waitFor(() => repo.getThread(p.id).status === 'waiting');
    await waitFor(() => document.querySelector('.work-lane').dataset.status === 'waiting');
    const selected = document.querySelector('.work-lane [aria-pressed="true"]');
    equal(selected.textContent, '等回复'); equal(document.activeElement, selected);
    assert(!document.querySelector('.sheet'));
    equal(document.querySelector('.detail-editor [aria-label="事项名称"]').value, '更新的项目');
    equal(document.querySelector('.detail-editor [aria-label="截止日"]').value, '2026-12-20');
    button(document, '完成编辑').click();
    await waitFor(() => repo.getThread(p.id).title === '更新的项目');
    await waitFor(() => document.querySelector('.detail-page').dataset.editing === 'false');
    equal(document.querySelector('.detail-page h1').textContent, '更新的项目');
    equal(repo.getThread(p.id).due_date, '2026-12-20'); equal(repo.getThread(p.id).counterpart, '联络同事');
    equal(repo.getThread(p.id).status, 'waiting');
    button(document, '编辑事项').click();
    button(document, '完结整件事').click();
    assert(document.querySelector('.sheet').textContent.includes('1 条子事线将标为已完结'));
    equal(repo.getThread(p.id).status, 'waiting');
    button(document.querySelector('.sheet'), '确认完结').click();
    await waitFor(() => repo.getThread(p.id).status === 'done');
    equal(repo.getThread(c.id).status, 'done');
  });
  await test('共享进展列全子事线，筛选时保留其他归属且不重复记录', async () => {
    const p = await thread('总项目');
    const a = await repo.createThread({ title: '流程', parent_id: p.id });
    const b = await repo.createThread({ title: '道具', parent_id: p.id });
    const outside = await thread('外部事项');
    const entry = await repo.recordEntry({ content: '同时影响流程和道具的进展', threadIds: [p.id, a.id, b.id, outside.id] });
    const links = repo.dump().links;
    mount(await detail({ params: [String(p.id), 'records'] }));
    equal(document.querySelectorAll('.tl-item').length, 1);
    equal([...document.querySelectorAll('.tag--branch')].map((node) => node.textContent), ['流程', '道具']);
    equal(document.querySelector('.tl-item__foot').textContent, '也挂在：外部事项');
    chooseMenuOption(document.querySelector('button.record-filter'), b.id);
    equal(document.querySelectorAll('.tl-item').length, 1);
    equal([...document.querySelectorAll('.tag--branch')].map((node) => node.textContent), ['流程']);
    equal(document.querySelector('.tl-item__foot').textContent, '也挂在：外部事项');
    equal(repo.entriesOfThread(a.id)[0].id, entry.id);
    equal(repo.entriesOfThread(b.id)[0].id, entry.id);
    equal(repo.dump().links, links);
  });
  await test('统筹待办在查看和编辑时都保留在子事线下方', async () => {
    const p = await thread('有统筹工作的项目');
    const child = await repo.createThread({ title: '子事线', parent_id: p.id });
    await repo.addTodo(p.id, '统筹确认');
    await repo.addTodo(child.id, '分支任务');
    mount(await detail({ params: [String(p.id)] }));
    const check = () => {
      equal(document.querySelector('.branch-overview').nextElementSibling.dataset.taskOwner, String(p.id));
      equal(document.querySelector('[data-task-owner] [data-done="false"]').dataset.todoId, String(repo.todosOfThread(p.id)[0].id));
    };
    check();
    button(document, '编辑事项').click(); check();
    assert(button(document.querySelector('.work-lane'), '删除子事线'));
    button(document, '完成编辑').click(); check();
  });
  await test('首页逾期待办按主事项含分支汇总计数，并保留实际定位目标', async () => {
    const p = await thread('主项目');
    const a = await repo.createThread({ title: '第一路', parent_id: p.id });
    const b = await repo.createThread({ title: '第二路', parent_id: p.id });
    const closed = await repo.createThread({ title: '已完结一路', parent_id: p.id });
    const target = await repo.addTodo(a.id, '最早的逾期待办', '2020-01-01');
    await repo.addTodo(p.id, '主事项逾期待办', '2020-01-02');
    await repo.addTodo(b.id, '另一路逾期待办', '2020-01-03');
    const done = await repo.addTodo(a.id, '已经完成', '2020-01-01'); await repo.updateTodo(done.id, { done: true });
    await repo.addTodo(closed.id, '完结分支里的旧任务', '2020-01-01'); await repo.updateThread(closed.id, { status: 'done' });
    const today = await thread('今天要做'); await repo.addTodo(today.id, '今天的任务', repo.todayYmd());
    mount(await home());
    equal(document.querySelector(`[data-thread-id="${p.id}"] .work-due`).textContent, '3 项待办逾期');
    equal(document.querySelector(`[data-thread-id="${today.id}"] .work-due`).textContent, '1 项待办今天到期');
    document.querySelector(`[data-thread-id="${p.id}"] .project__title`).click();
    await waitFor(() => location.hash.includes(`todo=${target.id}`));
    await repo.updateTodo(target.id, { done: true });
    mount(await home());
    equal(document.querySelector(`[data-thread-id="${p.id}"] .work-due`).textContent, '2 项待办逾期');
    await repo.updateThread(p.id, { due_date: '2020-01-01' });
    mount(await home());
    equal(document.querySelector(`[data-thread-id="${p.id}"] .work-due`).textContent, '事项已逾期');
  });
  await test('进展视图按分支筛选，主线与分支共用记录不重复', async () => {
    const p = await thread('项目'); const a = await repo.createThread({ title: '甲分支', parent_id: p.id });
    const b = await repo.createThread({ title: '乙分支', parent_id: p.id });
    await repo.recordEntry({ content: '共用记录', threadIds: [p.id, a.id] });
    await repo.recordEntry({ content: '乙的记录', threadIds: [b.id] });
    mount(await detail({ params: [String(p.id), 'records'] }));
    equal(document.querySelectorAll('.tl-item').length, 2);
    const filter = document.querySelector('button.record-filter');
    chooseMenuOption(filter, a.id);
    equal(filter.textContent, a.title);
    assert(document.activeElement === filter);
    equal(document.querySelectorAll('.tl-item').length, 1);
    assert(document.querySelector('.tl-item').textContent.includes('共用记录'));
    chooseMenuOption(filter, b.id);
    assert(document.querySelector('.tl-item').textContent.includes('乙的记录'));
  });
  await test('进展首屏收起长文和多附件，展开状态保留，从搜索进入直接显示原文', async () => {
    const t = await thread();
    const note = '分工已经确认\n\n开场前检查照明，入口处预留通行空间。';
    const files = ['清单.txt', '分工.txt'].map(name => ({ name, blob: new Blob(['样例'], { type: 'text/plain' }) }));
    const entry = await repo.recordEntry({ content: note, threadIds: [t.id], attachments: files });
    await repo.recordEntry({ content: '场地已确认', threadIds: [t.id] });
    const params = [String(t.id), 'records'];
    const row = () => document.querySelector(`[data-entry-id="${entry.id}"]`);
    const toggle = () => row().querySelector('.tl-summary');
    mount(await detail({ params }));
    equal(toggle().getAttribute('aria-expanded'), 'false');
    assert(row().innerText.includes('分工已经确认') && !row().innerText.includes('照明'));
    equal(row().querySelector('.atts').offsetHeight, 0);
    const actions = document.querySelector('.compose--detail .compose__actions');
    equal(actions.offsetHeight, 0);
    type(document.querySelector('.compose--detail textarea'), '临时草稿');
    assert(actions.offsetHeight > 0);
    type(document.querySelector('.compose--detail textarea'), '');
    toggle().click();
    assert(row().querySelector('.atts').offsetHeight > 0 && row().innerText.includes('照明'));
    button(document, '编辑事项').click();
    equal(toggle().getAttribute('aria-expanded'), 'true');
    button(document, '完成编辑').click();
    toggle().click();
    assert(!row().innerText.includes('照明'));
    destroyDetail();
    mount(await detail({ params, query: new URLSearchParams({ entry: entry.id }) }));
    equal(toggle().getAttribute('aria-expanded'), 'true');
    equal(row().querySelector('.tl-item__body').textContent, note);
    equal(row().querySelectorAll('.atts a[download]').length, 2);
  });
  await test('待办页共用总览的日期和时段，展开、定位与修改保留原文', async () => {
    const t = await thread();
    const today = repo.todayYmd();
    const late = await repo.addTodo(t.id, '14:00–15:00｜检查音响', today);
    const early = await repo.addTodo(t.id, '09:00–10:00｜校对手册。逐项核对标题和页码。', today);
    const params = [String(t.id), 'todos'];
    const first = () => document.querySelector('.todo-records .todo');
    mount(await detail({ params }));
    equal(document.querySelectorAll('.todo-records .agenda-day__label').length, 1);
    assert(!document.querySelector('.todo-records .todo__due'));
    equal(first().dataset.todoId, String(early.id));
    assert(!first().innerText.includes('页码'));
    first().querySelector('.todo__text').click();
    assert(first().innerText.includes('页码') && !repo.getTodo(early.id).done);
    first().querySelector('.todo__box').click();
    await waitFor(() => first().dataset.todoId === String(late.id));
    assert(document.activeElement === first().querySelector('.todo__box'));
    destroyDetail();
    mount(await detail({ params, query: new URLSearchParams({ todo: early.id }) }));
    const done = document.querySelector('.work-completed');
    done.open = true;
    equal(done.querySelector('.todo__text').textContent, early.title);
    button(document, '编辑事项').click();
    document.querySelector('.work-completed button.todo__text').click();
    equal(document.querySelector('textarea[aria-label="待办内容"]').value, early.title);
  });
  await test('进展记录内直接写，分支草稿独立且保存后在列表可见', async () => {
    const p = await thread('项目'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    mount(await detail({ params: [String(p.id), 'records'], query: new URLSearchParams({ filter: p.id }) }));
    const input = () => document.querySelector('.compose--detail textarea');
    const target = () => document.querySelector('.compose-scope .choice-menu__button');
    equal([...document.querySelectorAll('.detail-tabs button')].map((node) => node.textContent), ['总览', '进展', '待办']);
    assert(!button(document, '记进展') && !document.querySelector('.sheet'));
    type(input(), '主线草稿');
    chooseMenuOption(target(), c.id);
    assert(document.activeElement === target());
    equal(menuFor(target()).querySelector(`[value="${p.id}"]`).textContent, '主事项 · 有草稿');
    type(input(), '分支进展');
    chooseMenuOption(target(), p.id);
    equal(input().value, '主线草稿');
    chooseMenuOption(target(), c.id);
    equal(input().value, '分支进展');
    destroyDetail(); mount(await detail({ params: [String(p.id), 'todos'] }));
    equal(input().value, '');
    destroyDetail(); mount(await detail({ params: [String(p.id), 'records'], query: new URLSearchParams({ filter: p.id }) }));
    equal(target().textContent, c.title);
    equal(input().value, '分支进展');
    const file = new File(['附件内容'], '场地.txt', { type: 'text/plain' });
    const transfer = new DataTransfer(); transfer.items.add(file);
    const picker = document.querySelector('.compose--detail input[type="file"]');
    picker.files = transfer.files; picker.dispatchEvent(new Event('change'));
    await waitFor(() => !!button(document, '保存进展') && !button(document, '保存进展').disabled);
    input().focus();
    button(document, '保存进展').click();
    await waitFor(() => document.querySelector('.tl-item')?.textContent.includes('分支进展'));
    equal(document.activeElement, input());
    equal(input().value, '');
    equal(document.querySelector('.record-filter').textContent, c.title);
    equal(repo.entriesOfThread(c.id).map((e) => e.content), ['分支进展']);
    equal(await repo.entriesOfThread(c.id)[0].attachments[0].blob.text(), '附件内容');
    equal(repo.entriesOfThread(p.id).length, 0);
  });
  await test('待办记录直接新增分支待办，失败保留输入，重试只新增一项', async () => {
    const p = await thread('项目'); const t = await repo.createThread({ title: '分支', parent_id: p.id });
    const previous = await repo.addTodo(p.id, '已完成的事项'); await repo.updateTodo(previous.id, { done: true });
    mount(await detail({ params: [String(p.id), 'todos'] }));
    equal(document.querySelector('.work-completed summary').textContent, '已完成');
    const target = document.querySelector('.compose-scope .choice-menu__button');
    chooseMenuOption(target, t.id);
    const input = document.querySelector('.compose--detail textarea'); type(input, '待保存的下一步');
    button(document, '截止日').click();
    type(document.querySelector('.sheet input[type="date"]'), '2026-12-20');
    button(document.querySelector('.sheet'), '确定').click();
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'todos') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try {
      button(document, '添加待办').click();
      await waitFor(() => [...document.querySelectorAll('.toast:not(.is-out)')].some((node) => node.textContent.includes('本地空间不足')));
      equal(input.value, '待保存的下一步'); equal(repo.todosOfThread(t.id).length, 0);
    } finally { IDBObjectStore.prototype.put = original; }
    button(document, '添加待办').click();
    await waitFor(() => document.querySelector('.todo-records').textContent.includes('待保存的下一步'));
    equal(repo.todosOfThread(t.id).length, 1);
    equal(repo.todosOfThread(t.id)[0].due_date, '2026-12-20');
    equal(repo.todosOfThread(p.id).length, 1);
    equal(input.value, '');
  });
  await test('编辑时每条子事线直接显示状态、删除和待办入口', async () => {
    const p = await thread('项目'); const a = await repo.createThread({ title: '第一路', parent_id: p.id });
    await repo.createThread({ title: '第二路', parent_id: p.id });
    const todo = await repo.addTodo(a.id, '完成这一项');
    await repo.recordEntry({ content: '最新进展', threadIds: [a.id] });
    const before = renderWorkMap(repo.getThread(p.id), { editing: true }); mount(before);
    assert(!before.querySelector('.work-lane__toggle'));
    for (const lane of before.querySelectorAll('.work-lane')) {
      assert(getComputedStyle(lane.querySelector('.work-lane__content')).display !== 'none');
      equal(lane.querySelectorAll('.work-status-option').length, 3);
      assert(button(lane, '删除子事线'));
    }
    assert(button(before, '完成这一项'));
    await repo.updateTodo(todo.id, { done: true });
    const after = renderWorkMap(repo.getThread(p.id), { editing: true }); mount(after);
    equal(after.querySelectorAll('.work-status-options').length, 2);
    equal(after.querySelector('.work-completed summary').textContent, '已完成 1 项');
  });
  await test('未列待办时不显示虚假的百分比，分支位置不随新消息变化', async () => {
    const p = await thread('项目'); const a = await repo.createThread({ title: '第一路', parent_id: p.id });
    const b = await repo.createThread({ title: '第二路', parent_id: p.id });
    assert(!taskMeter(repo.getThread(p.id)).querySelector('[role="progressbar"]'));
    await repo.recordEntry({ content: '后来的消息', threadIds: [b.id] });
    const map = renderWorkMap(repo.getThread(p.id));
    equal([...map.querySelectorAll('.work-lane')].map((n) => Number(n.dataset.threadId)), [a.id,b.id]);
  });
  await test('分支默认只看内容，进入编辑后可改待办，退出后恢复简洁展示', async () => {
    const p = await thread('项目'); const c = await repo.createThread({ title: '分支', parent_id: p.id });
    await repo.addTodo(c.id, '原待办'); mount(await detail({ params: [String(p.id)] }));
    assert(document.querySelector('h3.work-lane__title'));
    assert(!document.querySelector('.work-status-options, button.work-todo__text, .work-add, .coordination-add'));
    assert(document.querySelector('.work-todo [role="checkbox"]'));
    button(document, '编辑事项').click();
    assert(!document.querySelector('.detail-editor').hidden);
    assert(!document.querySelector('.thread-head button.work-status'));
    assert(!button(document, '事项设置'));
    equal(document.querySelectorAll('[data-edit-action="new-branch"]').length, 1);
    assert(button(document, '删除事项'));
    document.querySelector('button.work-todo__text').click();
    type(document.querySelector('[aria-label="待办内容"]'), '确认新流程');
    type(document.querySelector('[aria-label="待办日期"]'), '2026-12-20');
    button(document.querySelector('.sheet'), '保存').click();
    await waitFor(() => !document.querySelector('.sheet'));
    equal(repo.todosOfThread(c.id)[0].title, '确认新流程');
    equal(repo.todosOfThread(c.id)[0].due_date, '2026-12-20');
    button(document, '完成编辑').click();
    assert(!document.querySelector('button.work-todo__text, .work-add'));
    assert(document.querySelector('.detail-editor').hidden);
    assert(document.querySelector('.work-lane').textContent.includes('确认新流程'));
    assert(!button(document, '记进展'));
  });
  await test('待办记录平时可勾选，编辑态可删除待办', async () => {
    const t = await thread('独立事项'); await repo.addTodo(t.id, '原待办'); await repo.addTodo(t.id, '另一项待办');
    mount(await detail({ params: [String(t.id), 'todos'] }));
    assert(document.querySelector('.todo__box'));
    assert(document.querySelector('span.todo__text'));
    button(document, '编辑事项').click();
    button(document, '原待办').click(); button(document.querySelector('.sheet'), '删除待办').click();
    button([...document.querySelectorAll('.sheet')].at(-1), '删除').click();
    await waitFor(() => document.querySelectorAll('.todo').length === 1);
    equal(repo.todosOfThread(t.id).map((todo) => todo.title), ['另一项待办']);
    button(document, '完成编辑').click(); document.querySelector('.todo__box').click();
    await waitFor(() => document.querySelector('.todo__box').getAttribute('aria-checked') === 'true');
    equal(repo.getThread(t.id).done_todos, 1);
  });
  await test('待办勾选失败恢复可操作状态，重试后才显示完成', async () => {
    const t = await thread(); await repo.addTodo(t.id, '需要保存的勾选');
    mount(await detail({ params: [String(t.id)] }));
    const checkbox = document.querySelector('.todo__box'); const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'todos') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try {
      checkbox.click(); await waitFor(() => !checkbox.disabled);
      equal(checkbox.getAttribute('aria-checked'), 'false'); equal(repo.getThread(t.id).done_todos, 0);
    } finally { IDBObjectStore.prototype.put = original; }
    checkbox.click(); await waitFor(() => document.querySelector('.todo__box').getAttribute('aria-checked') === 'true');
    equal(repo.getThread(t.id).done_todos, 1);
  });
  await test('历史默认可看图，编辑入口只在编辑模式出现且能保存修改', async () => {
    const t = await thread();
    const blob = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l6kAAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], { type: 'image/png' });
    await repo.recordEntry({ content: '原始消息', threadIds: [t.id], attachments: [{ name: '预览.png', blob }] });
    mount(await detail({ params: [String(t.id), 'records'] }));
    assert(!document.querySelector('.tl-item__edit'));
    document.querySelector('.att__preview').click(); assert(document.querySelector('.sheet img')); closeSheets();
    button(document, '编辑事项').click(); assert(document.querySelector('.att__preview'));
    button(document, '编辑记录').click();
    button(document.querySelector('.sheet'), '移除').click();
    equal(repo.entriesOfThread(t.id)[0].attachments.length, 1);
    type(document.querySelector('.sheet textarea'), '更新后的消息');
    button(document.querySelector('.sheet'), '保存').click();
    await waitFor(() => document.querySelector('.tl-item__body')?.textContent === '更新后的消息');
    button(document, '完成编辑').click();
    assert(!document.querySelector('.tl-item__edit, .att__preview')); equal(repo.entriesOfThread(t.id)[0].content, '更新后的消息');
  });
  await test('首页每件事只有一个打开入口，顶栏直达与批量新建可用', async () => {
    const p = await thread('项目');
    const a = await repo.createThread({ title: '内部流程分支', parent_id: p.id, due_date: '2020-01-01' });
    const b = await repo.createThread({ title: '内部物料分支', parent_id: p.id, due_date: '2020-01-02' });
    await repo.addTodo(a.id, '内部流程待办');
    const done = await repo.addTodo(b.id, '内部物料待办'); await repo.updateTodo(done.id, { done: true });
    await repo.recordEntry({ content: '尚未归类' }); mount(await home());
    equal([...document.querySelectorAll('.project .project__title')].map((b) => b.textContent), ['项目']);
    equal([...document.querySelectorAll('.project button')].map((b) => b.textContent), ['', '项目']);
    assert(!document.getElementById('app').textContent.includes('内部'));
    equal(document.querySelectorAll('.work-map').length, 0);
    equal(document.querySelector('.project .task-meter').dataset.total, '2');
    equal(document.querySelector('.project .task-meter').dataset.done, '1');
    equal([...document.querySelectorAll('.project .work-due')].map((node) => node.textContent), ['事项已逾期']);
    assert(!document.querySelector('.attention-strip__item'));
    const nav = document.querySelector('.topbar nav');
    equal([...nav.querySelectorAll('a')].map((a) => a.hash), ['#/search', '#/inbox', '#/settings']);
    equal(nav.querySelector('[href="#/inbox"]').getAttribute('aria-label'), '收件箱，1 条待归类');
    button(document, '新建事项').click(); button(document.querySelector('.sheet'), '一次建多件').click();
    type(document.querySelector('.sheet textarea'), '1. 新项目甲\n2．新项目乙\n项目\n新项目甲');
    assert(document.querySelector('.sheet [role="status"]').textContent.includes('将新建 2 条，跳过 2 条重名'));
    button(document.querySelector('.sheet'), '建立').click();
    await waitFor(() => !document.querySelector('.sheet'));
    equal(document.querySelectorAll('.project').length, 3); equal(repo.listThreads().length, 3);
  });
  await test('新建事项中文选字不误提交，失败保留输入并可重试', async () => {
    mount(await home()); button(document, '新建事项').click();
    const input = document.querySelector('[aria-label="事项名称"]'); type(input, '待建立的事项');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    equal(repo.listThreads().length, 0); assert(document.querySelector('.sheet'));
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'threads') throw new DOMException('quota', 'QuotaExceededError'); return original.apply(this, args); };
    try {
      button(document.querySelector('.sheet'), '建立').click();
      await waitFor(() => !!document.querySelector('.sheet .form-error').textContent);
      equal(input.value, '待建立的事项'); equal(repo.listThreads().length, 0);
    } finally { IDBObjectStore.prototype.put = original; }
    button(document.querySelector('.sheet'), '建立').click(); await waitFor(() => !document.querySelector('.sheet'));
    equal(repo.listThreads().map((t) => t.title), ['待建立的事项']); assert(document.querySelector('.project.is-fresh'));
  });
  await test('未选归属不能提交，取消待新建的归类不留空事项', async () => {
    const entry = await repo.recordEntry({ content: '待归类记录' });
    mount(await inbox());
    document.querySelector('.inbox-text').click();
    assert(!document.querySelector('.sheet'));
    button(document, '批量处理').click();
    document.querySelector('.inbox-text').click();
    equal(document.querySelector('.thread--inbox [role="checkbox"]').getAttribute('aria-checked'), 'false');
    document.querySelector('.thread--inbox [role="checkbox"]').click();
    equal(document.querySelector('.thread--inbox [role="checkbox"]').getAttribute('aria-checked'), 'true');
    button(document, '退出选择').click();
    async function propose() {
      button(document, '归类').click();
      const sheet = document.querySelector('.sheet');
      assert(sheet.querySelector('.btn--primary').disabled);
      type(sheet.querySelector('input'), '新归属');
      await waitFor(() => !!button(sheet, '新建事线「新归属」'));
      button(sheet, '新建事线「新归属」').click();
      assert(sheet.textContent.includes('确认后新建'));
      equal(repo.listThreads().length, 0);
      return sheet;
    }
    button(await propose(), '取消').click();
    equal(repo.listThreads().length, 0); equal(repo.inboxCount(), 1);
    button(await propose(), '新建并归类（1）').click();
    await waitFor(() => repo.inboxCount() === 0);
    equal(repo.entriesOfThread(repo.listThreads()[0].id)[0].id, entry.id);
  });
  await test('收件箱从部分勾选切换到全选，可取消全选并一次归类', async () => {
    const t = await thread('本周安排');
    const note = await repo.recordEntry({ content: '确定时间了' });
    const file = await repo.recordEntry({ attachments: [{ name: '日程.txt', blob: new Blob(['日程']) }] });
    mount(await inbox());
    const app = document.getElementById('app');
    const checks = () => [...app.querySelectorAll('.thread--inbox [role="checkbox"]')];
    const selectedCount = () => app.querySelector('.batch-actions [role="status"]').textContent;
    button(app, '批量处理').click();
    equal(document.activeElement, button(app, '全选'));
    checks()[0].click();
    equal(selectedCount(), '已选 1 条');
    button(app, '全选').click();
    equal(selectedCount(), '已选 2 条');
    assert(checks().every((check) => check.getAttribute('aria-checked') === 'true'));
    button(app, '取消全选').click();
    assert(button(app, '归类所选').disabled && button(app, '删除所选').disabled);
    assert(checks().every((check) => check.getAttribute('aria-checked') === 'false'));
    button(app, '全选').click();
    button(app, '归类所选').click();
    const dialog = document.querySelector('.sheet');
    button(dialog, '本周安排').click();
    button(dialog, '归到 1 条事线').click();
    await waitFor(() => !!app.querySelector('.empty__title'));
    equal(repo.entriesOfThread(t.id).map((entry) => entry.id), [file.id, note.id]);
    equal(repo.entriesOfThread(t.id)[0].attachments[0].file_name, '日程.txt');
  });
  await test('收件箱全选只确认一次，可取消；批量删除正文和附件一起提交', async () => {
    const t = await thread('已有归属');
    const keep = await repo.recordEntry({ content: '已归类记录', threadIds: [t.id] });
    await repo.recordEntry({ content: '待处理消息' });
    await repo.recordEntry({ attachments: [{ name: '待处理附件.txt', blob: new Blob(['附件']) }] });
    mount(await inbox());
    const app = document.getElementById('app');
    button(app, '批量处理').click();
    button(app, '全选').click();
    const askToDelete = () => {
      button(app, '删除所选').click();
      const dialog = document.querySelector('.sheet');
      assert(dialog.textContent.includes('删除所选的 2 条记录？'));
      return dialog;
    };
    button(askToDelete(), '取消').click();
    equal(repo.inboxCount(), 2);
    assert(button(app, '取消全选').isConnected);

    const dialog = askToDelete();
    const original = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (...args) {
      if (this.name === 'attachments') throw new DOMException('模拟附件删除失败', 'UnknownError');
      return original.apply(this, args);
    };
    try {
      button(dialog, '删除').click();
      await waitFor(() => dialog.querySelector('.form-error').textContent.includes('模拟附件删除失败'));
      equal((await db.getAll('entries')).length, 3);
      equal((await db.getAll('attachments')).length, 1);
    } finally { IDBObjectStore.prototype.delete = original; }
    button(dialog, '删除').click();
    await waitFor(() => !!app.querySelector('.empty__title'));
    equal((await db.getAll('entries')).map((entry) => entry.id), [keep.id]);
    equal((await db.getAll('attachments')).length, 0);
  });
  await test('清空确认只有在口令正确时可用，取消后数据保留', async () => {
    await thread('要保留的数据'); mount(await settings());
    button(document, '清空').click();
    const sheet = document.querySelector('.sheet');
    const confirm = button(sheet, '确认清空');
    assert(confirm.disabled);
    type(sheet.querySelector('input'), '取消'); assert(confirm.disabled);
    type(sheet.querySelector('input'), '清空'); assert(!confirm.disabled);
    button(sheet, '取消').click(); equal(repo.listThreads().length, 1);
  });
  await test('完结点赞只出现一次，撤销、下次操作、图片失败和弹窗都能收起它', async () => {
    const item = await thread();
    mount(home());
    const pop = () => document.querySelector('.companion-pop');
    const meta = document.createElement('meta');
    meta.name = 'shixian-stickers';
    meta.content = 'cheer.png,wave.png,../ignore.png';
    document.head.append(meta);
    // 控制图片返回顺序，测试时不需要个人表情或登录接口。
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(value) {
      if (value.startsWith('/api/shixian/assistant/stickers/')) this.dataset.file = value.split('/').pop();
      else src.set.call(this, value);
    } });
    try {
      document.querySelector('.project__finish').click();
      assert(!pop());
      await waitFor(pop);
      const image = pop().querySelector('img');
      equal(image.dataset.file, 'cheer.png');
      assert(pop().hidden && repo.getThread(item.id).status === 'done');
      image.dispatchEvent(new Event('load'));
      assert(!pop().hidden && pop().getAttribute('aria-hidden') === 'true' && getComputedStyle(pop()).pointerEvents === 'none');
      button(document.querySelector('.toast:not(.is-out)'), '撤销').click();
      assert(!pop());
      await waitFor(() => repo.getThread(item.id).status === 'active');
      toast('保存成功', { reaction: 'wave' });
      const late = pop().querySelector('img');
      toast('已完结', { reaction: 'cheer' });
      late.dispatchEvent(new Event('load'));
      equal(document.querySelectorAll('.companion-pop').length, 1);
      assert(pop().hidden && pop().dataset.face === 'cheer');
      pop().querySelector('img').dispatchEvent(new Event('error'));
      assert(!pop() && document.querySelector('.toast').textContent === '已完结');
      toast('保存成功', { reaction: 'missing' });
      assert(!pop());
      toast('继续输入', { reaction: 'wave' });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      assert(!pop() && document.querySelector('.toast').textContent === '继续输入');
      toast('保存成功', { reaction: 'wave' });
      sheet({ title: '修改' }).close();
      assert(!pop());
    } finally {
      meta.remove();
      Object.defineProperty(HTMLImageElement.prototype, 'src', src);
    }
  });
  await test('连续操作时旧成功提示不遮挡弹窗，当前反馈留在弹窗内', async () => {
    toast('较早的操作');
    const dismiss = toast('刚刚保存成功');
    equal([...document.querySelectorAll('.toast-wrap .toast')].map((node) => node.textContent), ['刚刚保存成功']);
    const dialog = sheet({ title: '修改待办日期' });
    assert(!document.querySelector('.toast-wrap').getClientRects().length);
    const clearError = toast('请选择有效日期');
    assert(dialog.panel.querySelector('[role="status"]').textContent.includes('请选择有效日期'));
    dialog.close(); clearError(); dismiss();
  });
  await test('提醒接续、编辑定位和搜索返回都保留当前目标', async () => {
    const p = await thread('活动事项');
    const c = await repo.createThread({ title: '活动分支', parent_id: p.id, status: 'waiting' });
    const other = await repo.createThread({ title: '下一路', parent_id: p.id });
    const todo = await repo.addTodo(c.id, '逾期的测试待办', '2020-01-01');
    const remaining = await repo.addTodo(c.id, '同组下一项');
    const second = await repo.addTodo(other.id, '第二条提醒', '2020-02-01');
    const entry = await repo.recordEntry({ content: '测试附件所在记录', threadIds: [c.id], attachments: [{ name: '定位样例.txt', blob: new Blob(['样例'], { type: 'text/plain' }) }] });
    const file = repo.entriesOfThread(c.id)[0].attachments[0];
    const freshEntry = await repo.recordEntry({ content: '签到检查', threadIds: [other.id] });
    const inboxEntry = await repo.recordEntry({ content: '待归类联络' });
    history.replaceState(null, '', '#/');
    const app = document.getElementById('app');
    await start(app);
    button(document, p.title).click();
    await waitFor(() => document.querySelector('.work-todo.is-located')?.dataset.todoId === String(todo.id));
    equal(document.activeElement.getAttribute('aria-label'), todo.title);
    const locatedTop = document.querySelector('.work-todo.is-located').getBoundingClientRect().top;
    const wasUnobscured = locatedTop >= document.querySelector('.topbar').getBoundingClientRect().bottom + 8
      && locatedTop < innerHeight - 80;
    const beforeScroll = scrollY;
    button(document, '编辑事项').click();
    assert(document.activeElement.matches('button.work-todo__text'));
    equal(document.activeElement.closest('[data-todo-id]').dataset.todoId, String(todo.id));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editedTop = document.querySelector('.work-todo.is-located').getBoundingClientRect().top;
    // 短页面滚到底时无法再保持原坐标；有滚动空间时应保留位置。
    const atBottom = Math.abs(scrollY - Math.max(0, document.documentElement.scrollHeight - innerHeight)) < 1;
    if (wasUnobscured && !atBottom) assert(Math.abs(editedTop - locatedTop) < 2, `进入编辑后提醒目标发生跳动：${locatedTop} → ${editedTop}，滚动 ${beforeScroll} → ${scrollY}`);
    assert(editedTop >= document.querySelector('.topbar').getBoundingClientRect().bottom, '编辑目标被顶栏遮挡');
    button(document, '完成编辑').click();
    equal(document.activeElement.getAttribute('aria-label'), todo.title);
    document.activeElement.click();
    await waitFor(() => document.activeElement?.getAttribute('aria-label') === remaining.title);
    equal(getComputedStyle(document.activeElement.closest('.work-todo')).boxShadow, 'none');
    assert(!document.querySelector(`[data-todo-id="${todo.id}"]`));
    button(document, '下一条提醒').click();
    await waitFor(() => document.activeElement?.getAttribute('aria-label') === second.title);
    document.activeElement.click();
    const group = () => document.querySelector(`.work-lane[data-thread-id="${other.id}"] .work-completed`);
    await waitFor(() => document.activeElement === group()?.querySelector('summary'));
    assert(!group().open);
    history.back(); await waitFor(() => !!document.querySelector('.home-page'));
    equal(document.activeElement.dataset.navKey, `project:${p.id}`);
    chooseHomeFilter('waiting');
    button(document, '活动事项').click();
    await waitFor(() => !!document.querySelector('.detail-page'));
    button(document, '编辑事项').click();
    document.querySelector('.work-lane__link').click();
    await waitFor(() => document.querySelector('.detail-page h1')?.textContent === c.title);
    equal(document.querySelector('.detail-page').dataset.editing, 'true');
    equal(document.querySelector('.thread-head__scope').textContent, `主事项 · ${p.title}`);
    assert(button(document, '移出主事项') && button(document, '删除子事线'));
    assert(!document.querySelector('.thread-head button, .thread-head a'));
    document.querySelector('[data-nav-key="view:records"]').click();
    await waitFor(() => document.querySelector(`.tl-item[data-entry-id="${entry.id}"]`));
    button(document.querySelector('.topbar'), '返回').click();
    await waitFor(() => !!document.querySelector('.work-map'));
    equal(document.querySelector('.detail-page').dataset.editing, 'true');
    equal(document.activeElement.dataset.navKey, `branch:${c.id}`);
    button(document, '完成编辑').click();
    history.back(); await waitFor(() => document.querySelector('.home-filter')?.textContent === '等回复');
    equal(document.activeElement.dataset.navKey, `project:${p.id}`);
    document.querySelector('.topbar a[href="#/search"]').click();
    await waitFor(() => !!document.querySelector('input[type="search"]'));
    type(document.querySelector('input[type="search"]'), '定位样例');
    await waitFor(() => !!document.querySelector('.search-hit__file'));
    document.querySelector(`[data-nav-key="entry:${entry.id}"]`).click();
    await waitFor(() => document.querySelector('.att.is-located')?.dataset.attachmentId === String(file.id));
    equal(document.activeElement.getAttribute('download'), '定位样例.txt');
    button(document.querySelector('.topbar'), '返回').click();
    await waitFor(() => document.querySelector('input[type="search"]')?.value === '定位样例');
    equal(document.activeElement.dataset.navKey, `entry:${entry.id}`);
    assert(document.activeElement.textContent.includes('刚查看'));
    const input = document.querySelector('input[type="search"]');
    input.dispatchEvent(new CompositionEvent('compositionstart'));
    type(input, '签到'); assert(document.querySelector('.search-results').inert);
    input.dispatchEvent(new CompositionEvent('compositionend'));
    assert(!document.querySelector('.search-results').inert);
    const result = document.querySelector('.search-result');
    equal(result.dataset.navKey, `entry:${freshEntry.id}`);
    equal(result.querySelector('mark').textContent, '签到');
    result.click();
    await waitFor(() => document.querySelector('.tl-item.is-located')?.dataset.entryId === String(freshEntry.id));
    history.back(); await waitFor(() => document.querySelector('input[type="search"]')?.value === '签到');
    equal(document.activeElement.dataset.navKey, `entry:${freshEntry.id}`);
    type(document.querySelector('input[type="search"]'), '无结果测试词');
    equal([...document.querySelectorAll('.search-results button')].map((node) => node.textContent), ['去收件箱看看（1 条待归类）']);
    type(document.querySelector('input[type="search"]'), '待归类联络');
    document.querySelector(`[data-nav-key="entry:${inboxEntry.id}"]`).click();
    await waitFor(() => document.activeElement.matches('.inbox-classify'));
    equal(document.activeElement.closest('[data-entry-id]').dataset.entryId, String(inboxEntry.id));
    history.back(); await waitFor(() => document.querySelector('input[type="search"]')?.value === '待归类联络');
    history.back(); await waitFor(() => document.querySelector('.home-filter')?.textContent === '等回复');
    equal(document.activeElement.hash, '#/search');
  });
  await test('搜索与跳转可按名称、主事项和相关人直达子事线，无结果时转去搜索记录', async () => {
    const parent = await repo.createThread({ title: '中期音乐会' });
    const lane = await repo.createThread({ title: '道具与卡片', parent_id: parent.id, counterpart: '生活部' });
    await repo.createThread({ title: '整理论文' });
    const done = await repo.createThread({ title: '道具清点' }); await repo.updateThread(done.id, { status: 'done' });
    const dialog = openQuickJump();
    const input = dialog.body.querySelector('.jump__input');
    const names = () => [...dialog.body.querySelectorAll('.jump__option .jump__name')].map((node) => node.textContent.replace(/\s/g, ''));
    type(input, '道具');
    equal(names().slice(0, 2), ['中期音乐会/道具与卡片', '道具清点']);
    equal(input.getAttribute('aria-activedescendant'), dialog.body.querySelector('.jump__option.is-active').id);
    type(input, '音乐会');
    assert(names().includes('中期音乐会/道具与卡片'), '主事项名称应能找到它的子事线');
    type(input, '生活部');
    assert(dialog.body.querySelector('.jump__option.is-active').textContent.includes('相关人 生活部'));
    type(input, '没有这件事');
    equal(names(), ['在全部进展和附件里搜索「没有这件事」']);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    equal(dialog.body.querySelectorAll('.jump__option.is-active').length, 1);
    dialog.close();
    assert(!document.querySelector('.sheet--jump'));
    equal(lane.parent_id, parent.id);
  });
  await test('搜索页先列最近打开（含子事线并带主事项名），其他在办事项不含已完结', async () => {
    const parent = await repo.createThread({ title: '中期音乐会' });
    const lane = await repo.createThread({ title: '道具与卡片', parent_id: parent.id });
    const other = await repo.createThread({ title: '整理论文' });
    const done = await repo.createThread({ title: '已结束的事' }); await repo.updateThread(done.id, { status: 'done' });
    const saved = localStorage.getItem('shixian:recent-threads');
    localStorage.setItem('shixian:recent-threads', JSON.stringify([lane.id, 99999]));
    try {
      mount(await searchPage());
      equal([...document.querySelectorAll('.section__title')].map((node) => node.textContent), ['最近打开', '其他在办的事']);
      const [recent, rest] = document.querySelectorAll('.section');
      equal([...recent.querySelectorAll('.thread__title')].map((node) => node.textContent.replace(/\s/g, '')), ['中期音乐会/道具与卡片']);
      const others = [...rest.querySelectorAll('.thread__title')].map((node) => node.textContent);
      assert(others.includes('整理论文') && others.includes('中期音乐会'), others.join('、'));
      assert(!others.includes('已结束的事'), '已完结的事不应占在办列表');
      type(document.querySelector('input[type="search"]'), '道具');
      assert([...document.querySelectorAll('.thread__title')].some((node) => node.textContent.replace(/\s/g, '') === '中期音乐会/道具与卡片'));
      equal(other.status, 'active');
    } finally {
      if (saved === null) localStorage.removeItem('shixian:recent-threads'); else localStorage.setItem('shixian:recent-threads', saved);
    }
  });
  await test('编辑主事项时可直接给某一路加带日期的待办，焦点落到新待办', async () => {
    const parent = await thread('主事项'); const lane = await repo.createThread({ title: '物料', parent_id: parent.id });
    await repo.createThread({ title: '另一路', parent_id: parent.id });
    mount(await detail({ params: [String(parent.id)] }));
    button(document, '编辑事项').click();
    await waitFor(() => !!document.querySelector('.work-lane__add'));
    equal(document.querySelectorAll('.work-lane__add').length, 2);
    document.querySelector(`.work-lane[data-thread-id="${lane.id}"] .work-lane__add`).click();
    const dialog = [...document.querySelectorAll('.sheet')].at(-1);
    assert(dialog.textContent.includes('给「物料」加待办'));
    type(dialog.querySelector('[aria-label="待办内容"]'), '核对海报尺寸');
    type(dialog.querySelector('input[type="date"]'), repo.addDays(repo.todayYmd(), 2));
    button(dialog, '保存').click();
    await waitFor(() => repo.todosOfThread(lane.id).length === 1);
    equal(repo.todosOfThread(lane.id).map((todo) => [todo.title, todo.due_date]), [['核对海报尺寸', repo.addDays(repo.todayYmd(), 2)]]);
    await waitFor(() => document.activeElement?.closest?.('.work-lane')?.dataset.threadId === String(lane.id));
    assert(document.activeElement.textContent.includes('核对海报尺寸'));
  });
  await test('首页勾掉随手待办后可在提示里撤销', async () => {
    const todo = await repo.addTodo(null, '交水电费');
    mount(await home());
    document.querySelector('.home-todos [role="checkbox"]').click();
    await waitFor(() => repo.todosOfThread(null)[0].done);
    const notice = await (async () => { await waitFor(() => [...document.querySelectorAll('.toast:not(.is-out)')].some((node) => node.textContent.includes('已完成「交水电费」'))); return [...document.querySelectorAll('.toast:not(.is-out)')].find((node) => node.textContent.includes('已完成「交水电费」')); })();
    button(notice, '撤销').click();
    await waitFor(() => !repo.todosOfThread(null)[0].done);
    await waitFor(() => !!document.querySelector(`.home-todos [data-todo-id="${todo.id}"][data-done="false"]`));
  });
  await test('选择归属时最近打开的事排在最前面', async () => {
    const first = await thread('先建的事'); const parent = await thread('主事项');
    const lane = await repo.createThread({ title: '刚看过的一路', parent_id: parent.id });
    const saved = localStorage.getItem('shixian:recent-threads');
    localStorage.setItem('shixian:recent-threads', JSON.stringify([lane.id]));
    try {
      const picking = pickThreads({ single: true, title: '归到事项' });
      await waitFor(() => !!document.querySelector('.sheet .pick-row'));
      const titles = [...document.querySelectorAll('.sheet .pick-row__title')].map((node) => node.textContent);
      equal(titles[0], '主事项 / 刚看过的一路');
      assert(titles.includes('先建的事'));
      closeSheets(); await picking.catch?.(() => {});
      equal(first.title, '先建的事');
    } finally {
      if (saved === null) localStorage.removeItem('shixian:recent-threads'); else localStorage.setItem('shixian:recent-threads', saved);
    }
  });
  closeSheets();
  const failed = results.filter((r) => !r.pass);
  document.getElementById('summary').textContent = `${results.length - failed.length} / ${results.length} 通过${failed.length ? `，${failed.length} 项失败` : '，全部通过'}`;
  document.getElementById('summary').dataset.status = failed.length ? 'failed' : 'passed';
  document.getElementById('app').replaceChildren();
  document.getElementById('layer').replaceChildren();
  const output = document.createElement('pre'); output.id = 'test-results'; output.hidden = true; output.textContent = JSON.stringify(results); document.body.appendChild(output);
}
run().catch((error) => { document.getElementById('summary').textContent = error.stack; });
