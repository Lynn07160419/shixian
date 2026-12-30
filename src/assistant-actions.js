import * as repo from './repo.js';
import { confirmDialog, showReaction } from './ui.js';
import { assistantReaction } from './components/companion.js';
import { confirmThreadsDeletion } from './components/thread-delete.js';
import { entryPath, todoPath } from './router.js';
import { rememberScheduleDraft } from './components/schedule.js';
import { prepareScheduleDraft } from './schedule-data.js';
import { parseYmd } from './format.js';
import { ensureScheduleAvailable } from './study.js';
import { executeStudyTool } from './study-actions.js';

export const ACTION_LABELS = {
  query_classrooms: '查询空闲教室',
  get_timetable: '查阅课表', create_course: '添加课表', update_course: '修改课表', delete_course: '删除课表',
  get_schedules: '查阅安排表', propose_schedule: '拟定安排表',
  get_records: '查阅记录', create_thread: '新建事项', update_thread: '修改事项',
  complete_thread: '完结整个事项', delete_threads: '删除事项', merge_threads: '合并事项',
  set_parent: '调整事项归属', record_entry: '记录进展', update_entry: '修改进展',
  delete_entry: '删除进展', attach_entries: '归类进展', detach_entry: '移出事项',
  add_todo: '添加待办', update_todo: '修改待办', delete_todo: '删除待办', delete_attachment: '删除附件',
};

function validate(value, schema, path = '参数') {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const types = [].concat(schema.type);
  const integer = Number.isSafeInteger(value) && types.includes('integer');
  if (!types.includes(type) && !integer) throw new Error(`${path}格式不正确。`);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path}不在可选范围内。`);
  if (type === 'null') return;
  if (type === 'string' && ((schema.minLength && !value.trim()) || value.length > (schema.maxLength ?? Infinity))) {
    throw new Error(`${path}长度不正确。`);
  }
  if (integer && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) {
    throw new Error(`${path}超出范围。`);
  }
  if (type === 'array') {
    if (value.length < (schema.minItems ?? 0) || value.length > 300) throw new Error(`${path}数量不正确。`);
    for (const item of value) validate(item, schema.items, path);
  }
  if (type === 'object') {
    const properties = schema.properties || {};
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) throw new Error(`${path}缺少 ${key}。`);
    }
    if (Object.keys(value).length < (schema.minProperties ?? 0)) throw new Error('请指定要修改的内容。');
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(properties, key)) throw new Error(`不支持参数 ${key}。`);
      validate(item, properties[key], key);
    }
  }
}

/**
 * 模型常把「没有」写成 null，或把对象包成一段 JSON 文字。先按参数说明还原成它本来的意思，再做格式检查：
 * 选填、且说明里不接受 null 的字段写了 null，当作没填；应是对象或数组却给了 JSON 文字，就解开。
 * 说明里允许 null 的字段（例如清空日期）保持原样。
 */
function normalize(value, schema) {
  if (!schema) return value;
  const types = [].concat(schema.type);
  if (typeof value === 'string' && !types.includes('string') && (types.includes('object') || types.includes('array'))) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && types.includes(Array.isArray(parsed) ? 'array' : 'object')) value = parsed;
    } catch { /* 解不开就交给格式检查说明问题 */ }
  }
  if (Array.isArray(value) && schema.items) return value.map((item) => normalize(item, schema.items));
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    const required = new Set(schema.required || []);
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      const property = schema.properties[key];
      if (item === null && property && !required.has(key) && ![].concat(property.type).includes('null')) continue;
      result[key] = property ? normalize(item, property) : item;
    }
    return result;
  }
  return value;
}

function requireRecord(table, id) {
  const record = repo.dump()[table].find((row) => row.id === id);
  if (!record) throw new Error('这条记录已不存在，请重新查询。');
  return record;
}

function readRecords(args) {
  const data = repo.dump();
  const owners = new Map();
  for (const { entry_id, thread_id } of data.links) {
    if (!owners.has(entry_id)) owners.set(entry_id, []);
    owners.get(entry_id).push(thread_id);
  }
  const linked = id => owners.get(id) || [];
  const ownerIds = Object.hasOwn(args, 'thread_id')
    ? new Set([args.thread_id, ...repo.childrenOf(args.thread_id).map((child) => child.id)]) : null;
  let rows = data[args.kind].filter((row) => {
    if (ownerIds) {
      if (args.kind === 'threads' && !ownerIds.has(row.id)) return false;
      if (args.kind === 'entries' && !(args.thread_id === null ? !linked(row.id).length : linked(row.id).some((id) => ownerIds.has(id)))) return false;
      if (args.kind === 'todos' && !ownerIds.has(row.thread_id)) return false;
      if (args.kind === 'attachments' && !ownerIds.has(row.thread_id)
        && !linked(row.entry_id).some((id) => ownerIds.has(id))) return false;
    }
    if (args.status && args.kind === 'threads' && repo.getThread(row.id).status !== args.status) return false;
    if (Object.hasOwn(args, 'done') && args.kind === 'todos' && row.done !== args.done) return false;
    if (args.due_before && (!row.due_date || row.due_date > args.due_before)) return false;
    if (args.due_after && (!row.due_date || row.due_date < args.due_after)) return false;
    return !args.query || [row.title, row.content, row.counterpart, row.file_name].some((text) => text?.toLowerCase().includes(args.query.toLowerCase()));
  });
  const total = rows.length;
  const offset = args.offset || 0;
  const limit = args.limit || 20;
  if (args.kind === 'entries') rows.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id);
  rows = rows.slice(offset, offset + limit).map((row) => {
    const { blob, data_base64, ...record } = row;
    if (args.kind === 'threads') {
      record.status = repo.getThread(row.id).status;
      record.link = `#/thread/${row.id}`;
    }
    if (args.kind === 'todos') record.link = '#' + todoPath(row);
    if (args.kind === 'entries') {
      record.thread_ids = linked(row.id);
      record.link = '#' + entryPath(row.id, record.thread_ids[0]);
    }
    return record;
  });
  return { total, records: rows, next_offset: offset + limit < total ? offset + limit : null };
}

// 模型给的编号需要和当前清单核对。标题里的星期只限制自动建议，不改待办的截止日。
function checkPlanTasks(draft, requestText) {
  const previous = repo.scheduleOn(draft.date);
  const todos = repo.listTodos().filter(todo => !todo.done);
  const day = '日一二三四五六'[parseYmd(draft.date).getDay()];
  const bad = [];
  for (const item of draft.items) {
    if (previous?.items.some(old => old.time === item.time && old.text === item.text && old.todo_id == item.todo_id)) continue;
    const matches = todos.filter(row => row.title === item.text.trim());
    const todo = item.todo_id ? repo.getTodo(item.todo_id) : matches.length === 1 ? matches[0] : null;
    if (item.todo_id && (!todo || todo.done || repo.getThread(todo.thread_id)?.status === 'done' ||
        (matches.length && !matches.includes(todo)) || (item.thread_id && todo.thread_id && item.thread_id !== todo.thread_id))) {
      bad.push(`「${item.text}」的关联待办已完成、已失效或与名称、归属不符，请重新核对。`);
      continue;
    }
    const hint = /^(?:每|本|这|下)?(?:周|星期|礼拜)([一二三四五六日天])(?![到至、和前后或一二三四五六日天])/.exec((todo?.title || item.text).trim());
    const overrideDay = /忽略星期|不管星期|不考虑星期|提前到|挪到|挪至|改到|推到|移到|提前做/.test(requestText);
    if (hint && hint[1].replace('天', '日') !== day && !overrideDay) {
      bad.push(`「${todo?.title || item.text}」写明${hint[0]}，目标日是周${day}，请留到指定日期。`);
      continue;
    }
    // 勾选已关联的时段会完成原待办。模型偶尔会把上一项的编号沿用到晚餐、休息等新条目。
    // 新关联必须同名，手动保存过的自定义名称则允许调整时间。
    if (todo && item.todo_id && todo.title.trim() !== item.text.trim() &&
        !previous?.items.some(old => old.todo_id === item.todo_id && old.text === item.text)) {
      delete item.todo_id;
      delete item.thread_id;
      continue;
    }
    if (todo && !item.todo_id && (item.thread_id == null || item.thread_id === todo.thread_id)) item.todo_id = todo.id;
  }
  if (!bad.length) return;
  const error = new Error(bad.join(' '));
  error.outcome = { ok: false, retryable: true, code: 'schedule_todos', error: error.message,
    instruction: '不要改写待办来绕过日期限制。移出不适合当天的任务，保留其余安排、用餐和休息，重新生成草案。' };
  throw error;
}

export async function executeAssistantTool(call, tools, { expectedRevision, requestText = '', cancelled: isCancelled } = {}) {
  const { name, arguments: encoded } = call.function;
  const definition = tools.find((tool) => tool.function.name === name)?.function;
  if (!definition || !Object.hasOwn(ACTION_LABELS, name)) throw new Error('暂不支持这项操作。');
  const args = normalize(JSON.parse(encoded), definition.parameters);
  try {
    validate(args, definition.parameters);
  } catch (error) {
    // 安排表格式不对时，让模型照说明改一次再交，而不是直接停在一句「格式不正确」上。
    if (name === 'propose_schedule') {
      error.outcome = { ok: false, retryable: true, code: 'schedule_format', error: error.message,
        instruction: '按 propose_schedule 的参数说明重新调用：用不到的字段直接省略，不写 null；只有需要净学习时长或番茄钟的条目才填 focus，而且必须是包含 work_minutes、session_minutes、break_minutes 三个整数的对象。保留用户原来的要求，不向用户重复确认。' };
    }
    throw error;
  }
  await repo.load();
  if (isCancelled?.()) return { ok: false, cancelled: true, error: '操作已停止。' };
  if (['query_classrooms', 'get_timetable', 'create_course', 'update_course', 'delete_course'].includes(name)) return executeStudyTool(name, args);
  if (name === 'get_records') return { ok: true, ...readRecords(args) };
  if (name === 'get_schedules') return { ok: true, schedules: args.date
    ? [repo.scheduleOn(args.date)].filter(Boolean)
    : repo.listSchedules().map(({ date, title, items }) => ({ date, title, count: items.length })) };
  if (expectedRevision !== repo.revision()) throw new Error('记录刚有更新，请重新读取后再操作。');
  const options = { expectedRevision };
  const success = (summary, path = '/', result = null) => {
    // 只在本次写入成功时反馈。恢复历史对话或重新渲染消息都不会重播。
    if (!isCancelled?.() && globalThis.document?.querySelector('.assistant-page')) {
      showReaction(assistantReaction(name, args.patch));
    }
    return { ok: true, modified: true, summary, path, result };
  };
  const threadResult = (record, action) => success(`${action}「${record.title}」`, `/thread/${record.id}`,
    { id: record.id, title: record.title, status: record.status, parent_id: record.parent_id });
  const cancelled = { ok: false, cancelled: true, summary: '已取消，未执行这项操作。' };
  switch (name) {
    case 'propose_schedule': {
      const draft = prepareScheduleDraft(args);
      checkPlanTasks(draft, requestText);
      const basedOn = repo.scheduleOn(draft.date)?.updated_at || null;
      const availability = await ensureScheduleAvailable(draft);
      rememberScheduleDraft(draft, availability);
      return { ok: true, modified: false, proposed: true, draft, basedOn,
        instruction: '页面已在对话中展示一张包含课程和值班的完整全天表。用户可继续聊天修改同一张表，满意后点保存；没有取消、没有保存失败，不再问A/B/C或复述一遍表格。' };
    }
    case 'create_thread':
      return threadResult(await repo.createThread({ ...args, expectedRevision }), '已建立');
    case 'update_thread':
      return threadResult(await repo.updateThread(args.id, args.patch, options), '已修改');
    case 'complete_thread': {
      const thread = repo.getThread(args.id);
      if (!thread) throw new Error('事项已不存在。');
      const confirmed = await confirmDialog({
        title: `完结「${thread.title}」？`,
        message: thread.children.length ? `同时完结 ${thread.children.length} 条子事线。待办和进展会保留。` : '待办和进展会保留。',
        confirmText: '完结', onConfirm: () => repo.completeThread(args.id, options),
      });
      return confirmed ? threadResult(repo.getThread(args.id), '已完结') : cancelled;
    }
    case 'delete_threads':
      return await confirmThreadsDeletion(args.ids, options) ? success('已删除所选事项') : cancelled;
    case 'merge_threads':
      return threadResult(await repo.mergeThreads({ title: args.title, threadIds: args.thread_ids, expectedRevision }), '已合并为');
    case 'set_parent':
      return threadResult(await repo.setParent(args.id, args.parent_id, options), '已调整归属');
    case 'record_entry': {
      const entry = await repo.recordEntry({ content: args.content, threadIds: args.thread_ids || [], occurredAt: args.occurred_at, expectedRevision });
      return success('已记录进展', entryPath(entry.id, args.thread_ids?.[0]), { id: entry.id });
    }
    case 'update_entry': {
      const entry = await repo.updateEntry(args.id, args.patch, options);
      const owner = repo.dump().links.find((link) => link.entry_id === entry.id)?.thread_id;
      return success('已修改进展', entryPath(entry.id, owner), { id: entry.id });
    }
    case 'attach_entries':
      await repo.attachEntries(args.entry_ids, args.thread_ids, options);
      return success(`已归类 ${args.entry_ids.length} 条进展`, entryPath(args.entry_ids[0], args.thread_ids[0]));
    case 'detach_entry': {
      await repo.detachEntry(args.entry_id, args.thread_id, options);
      return success('已移出事项', '/inbox');
    }
    case 'add_todo': {
      const todo = await repo.addTodo(args.thread_id, args.title, args.due_date, options);
      return success(`已添加待办「${todo.title}」`, todoPath(todo), { id: todo.id });
    }
    case 'update_todo': {
      const todo = await repo.updateTodo(args.id, args.patch, options);
      return success(`${todo.done ? '已完成' : '已更新'}待办「${todo.title}」`, todoPath(todo), { id: todo.id });
    }
    case 'delete_entry':
    case 'delete_todo':
    case 'delete_attachment': {
      const table = { delete_entry: 'entries', delete_todo: 'todos', delete_attachment: 'attachments' }[name];
      const row = requireRecord(table, args.id);
      const text = row.title || row.content || row.file_name;
      const details = name === 'delete_entry' ? '\n这条进展在所有事项中的关联及其附件会一起删除。' : '';
      const remove = { delete_entry: repo.deleteEntry, delete_todo: repo.deleteTodo, delete_attachment: repo.deleteAttachment }[name];
      const result = await confirmDialog({
        title: `${ACTION_LABELS[name]}？`, message: text + details, confirmText: '删除', danger: true,
        onConfirm: async () => { await remove(args.id, options); return true; },
      });
      return result ? success(`已${ACTION_LABELS[name]}`) : cancelled;
    }
    default:
      throw new Error('暂不支持这项操作。');
  }
}
