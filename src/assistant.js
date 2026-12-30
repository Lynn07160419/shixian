import * as repo from './repo.js';
import { SignInRequired, sharedMode, openSignIn } from './sync.js';
import { ACTION_LABELS, executeAssistantTool } from './assistant-actions.js';
import { hasProtocol } from './assistant-protocol.js';

const storageKey = 'shixian:assistant:v1';
const errors = {
  assistant_not_configured: '智能对话暂未启用。',
  assistant_config: '请检查接口地址、模型名称和 API Key。',
  assistant_storage: '模型配置暂时无法保存，请稍后重试。',
  model_credentials: 'API Key 未通过验证，请检查密钥或模型使用权限。',
  model_limit: '模型调用已达限额，请稍后重试或检查账户额度。',
  model_rate_limit: '模型调用已达限额，请稍后重试或检查账户额度。',
  model_request: '模型没有接受这次请求，请检查接口地址和模型名称。',
  model_unavailable: '暂时连不上模型，可以稍后继续。',
  model_response: '这次模型回复不完整，可以继续重试。',
  model_protocol: '这份安排没有生成完成，可以继续回复重新整理。',
  conversation: '这段对话暂时无法继续，请开启新对话。',
  conversation_large: '这段对话较长，请开启新对话继续处理。',
};
const listeners = new Set();
const reviewTools = new Set(['get_timetable', 'get_schedules', 'get_records', 'query_classrooms', 'propose_schedule']);
const historyLimit = 8;
export const recentChats = [];
export const chat = { messages: [], draft: '', readOnly: false, intent: '', source: null, busy: false, activity: '', partial: '', error: '', config: null };
let controller = null;
let stopping = false;

try {
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
  if (Array.isArray(saved.messages)) chat.messages = saved.messages;
  if (typeof saved.draft === 'string') chat.draft = saved.draft;
  chat.readOnly = saved.readOnly === true;
  chat.intent = saved.intent || '';
  chat.source = saved.source || null;
  if (Array.isArray(saved.history)) recentChats.push(...saved.history.filter(row => Array.isArray(row?.messages)).slice(0, historyLimit));
  const pending = new Map();
  for (const message of chat.messages) {
    for (const call of message.tool_calls || []) pending.set(call.id, call);
    if (message.role === 'tool') pending.delete(message.tool_call_id);
  }
  for (const id of pending.keys()) chat.messages.push({ role: 'tool', tool_call_id: id,
    content: JSON.stringify({ ok: false, cancelled: true, error: '页面重新打开，已停止未完成的操作，请核对当前记录。' }) });
  if (typeof saved.error === 'string') chat.error = saved.error;
  if (chat.messages.length && chat.messages.at(-1).role !== 'assistant') {
    chat.error = '上次对话尚未完成。可以继续回复，或发送新消息核对当前记录。';
  }
  if (chat.messages.at(-1)?.role === 'assistant' && hasProtocol(chat.messages.at(-1).content)) chat.error = errors.model_protocol;
} catch { /* A new conversation can still run when session storage is unavailable. */ }

function activeChat() {
  const { messages, draft, readOnly, intent, source, error } = chat;
  return { messages, draft, readOnly, intent, source, error };
}

function save() {
  // 只在当前标签页保留。存储空间不足时，优先保存正在写的这段对话。
  for (let count = recentChats.length; count >= 0; count--) {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ ...activeChat(), history: recentChats.slice(0, count) }));
      return;
    } catch (error) { if (error.name !== 'QuotaExceededError') break; }
  }
}

function notify() { for (const listener of listeners) listener(chat); }

export function watchChat(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// 追加要求时仍能区分同名待办。用户从问题里删去某一项后，不再把它交给助手。
function editedSource(value) {
  if (chat.source?.thread) {
    const title = repo.getThread(chat.source.thread)?.title;
    if (title && value.includes(`「${title}」`)) return chat.source;
  }
  if (Array.isArray(chat.source?.todos)) {
    const lines = new Set(value.split('\n').map(line => line.trim()));
    const todos = chat.source.todos.filter(id => {
      const todo = repo.getTodo(id);
      return todo && lines.has(`· ${todo.title}`);
    });
    if (todos.length) return { todos };
  }
  return null;
}

export function setChatDraft(value, { readOnly = chat.readOnly, intent = '', source = editedSource(value) } = {}) {
  chat.draft = value;
  chat.readOnly = readOnly;
  chat.intent = intent;
  chat.source = source;
  save();
}

export function setReviewMode(value) {
  chat.readOnly = value;
  if (!value) chat.intent = '';
  save(); notify();
}

export function reviseScheduleDraft(message, draft) {
  if (!chat.messages.includes(message)) return;
  const result = JSON.parse(message.content);
  message.content = JSON.stringify({ ...result, draft, edited: true });
  save();
}

export function markScheduleSaved(message, schedule) {
  if (!message || !chat.messages.includes(message)) return;
  const result = JSON.parse(message.content);
  message.content = JSON.stringify({ ...result, saved: { id: schedule.id, date: schedule.date, updated_at: schedule.updated_at } });
  save(); notify();
}

async function successful(response) {
  if (response.status === 401) { openSignIn(); throw new SignInRequired(); }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(errors[error.error] || '暂时连不上事线，请稍后重试。');
  }
  return response;
}

async function call(path, options = {}) {
  if (!sharedMode) throw new Error('请在已部署的事线网址中使用智能对话。');
  try {
    return await successful(await fetch('/api/shixian/assistant' + path, {
      ...options, credentials: 'same-origin', cache: 'no-store',
    }));
  } catch (error) {
    if (error.name === 'TypeError') throw new Error('暂时连不上事线，请稍后重试。');
    throw error;
  }
}

export async function readAssistantConfig() {
  const response = await call('', { signal: AbortSignal.timeout(12000) });
  chat.config = await response.json();
  notify();
  return chat.config;
}

export async function configureAssistant(config) {
  const response = await call('', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config),
    signal: AbortSignal.timeout(65000),
  });
  chat.config = await response.json();
  notify();
  return chat.config;
}

// 只截断请求里的完整旧轮次，不能把工具调用和它的结果拆开。界面保留完整对话。
export function requestHistory(messages) {
  let bytes = 0, first = messages.length;
  const encoder = new TextEncoder();
  for (let i = messages.length - 1; i >= 0; i--) {
    bytes += encoder.encode(JSON.stringify(messages[i])).byteLength + 1;
    if (messages.length - i > 280 || bytes > 1800000) break;
    if (messages[i].role === 'user') first = i;
  }
  if (first === messages.length) throw new Error(errors.conversation_large);
  return messages.slice(first);
}

async function requestReply(finalOnly) {
  controller = new AbortController();
  const requestController = controller;
  const timer = setTimeout(() => requestController.abort(), 120000);
  try {
    const response = await call('', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: requestHistory(chat.messages), final_only: finalOnly }), signal: controller.signal,
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result = null;
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(errors[event.error] || '模型回复中断，可以继续重试。');
        if (event.reset) { chat.partial = ''; chat.activity = '正在重新整理回复…'; notify(); }
        if (event.delta) { chat.partial += event.delta; chat.activity = '正在回复…'; notify(); }
        if (event.message) result = event;
      }
      if (done) break;
    }
    if (!result || !Number.isSafeInteger(result.revision)) throw new Error(errors.model_response);
    if (hasProtocol(result.message?.content)) throw new Error(errors.model_protocol);
    return result;
  } finally {
    clearTimeout(timer);
    controller = null;
  }
}

export async function sendChat(text, shortcut = null) {
  const content = text.trim();
  if (!content || content.length > 12000 || chat.busy) return;
  if (!chat.config?.configured) throw new Error(errors.assistant_not_configured);
  const priorityQuestion = /^(?:我|今天|现在|应该|该|要|可以)*先做(?:什么|啥|哪几件事|哪三件事)[？?。]?$/.test(content);
  const intent = shortcut?.intent || (priorityQuestion ? 'priorities' : shortcut ? '' : chat.intent);
  const source = shortcut ? shortcut.source : chat.source;
  const readOnly = !!shortcut || chat.readOnly || !!intent || /只给建议|只做回顾|只起草|只读查询|不(要)?(修改|改动|写入|保存)任何记录/.test(content);
  chat.messages.push({ role: 'user', content, sent_at: new Date().toISOString(), read_only: readOnly,
    ...(intent ? { intent } : {}), ...(source ? { source } : {}), ...(shortcut?.label ? { label: shortcut.label } : {}) });
  // 快捷提问只发送用户点的那一项，未发送的手写内容、归属和权限原样保留。
  if (!shortcut || !chat.draft.trim()) {
    chat.source = null;
    chat.draft = '';
    chat.intent = '';
    if (shortcut) chat.readOnly = true;
  }
  save();
  return continueChat();
}

export async function continueChat() {
  if (chat.busy || !chat.messages.length) return;
  if (chat.messages.at(-1).role === 'assistant' && hasProtocol(chat.messages.at(-1).content)) {
    const last = chat.messages.findLast(row => row.role === 'user');
    chat.messages.push({ role: 'user', content: '请继续处理上一条尚未完成的请求，重新整理安排；不要重复已经成功的操作。',
      read_only: last?.read_only === true, sent_at: new Date().toISOString() });
    save();
  }
  stopping = false;
  chat.busy = true;
  chat.error = '';
  let finalOnly = false;
  let scheduleRetries = 0;
  let repairingSchedule = false;
  const question = chat.messages.findLast(row => row.role === 'user');
  const review = question?.read_only === true;
  notify();
  try {
    for (let round = 0; round < 13 && !stopping; round++) {
      chat.activity = repairingSchedule ? '正在避开课表重新安排…' : '正在查看事线…';
      chat.partial = '';
      notify();
      const result = await requestReply(finalOnly || round === 12);
      if (stopping) break;
      chat.partial = '';
      chat.messages.push(result.message);
      save();
      notify();
      const calls = result.message.tool_calls || [];
      if (!calls.length) break;
      let revision = result.revision;
      for (const tool of calls) {
        let outcome;
        if (stopping || finalOnly) outcome = { ok: false, cancelled: true, error: '后续操作已停止。' };
        else if ((review || repairingSchedule) && !reviewTools.has(tool.function.name)) {
          outcome = { ok: false, error: review ? '本轮只读，未改动记录。如需执行操作，请切换模式后再发送。'
            : '正在调整安排，其他课表和记录没有改动。请先完成这份安排。' };
        }
        else {
          chat.activity = `正在${ACTION_LABELS[tool.function.name] || '处理'}…`;
          notify();
          try {
            if (stopping) outcome = { ok: false, cancelled: true, error: '操作已停止。' };
            else {
              outcome = await executeAssistantTool(tool, chat.config.tools, { expectedRevision: revision, requestText: question?.content, cancelled: () => stopping });
              if (outcome.modified) revision = repo.revision();
            }
          } catch (error) { outcome = error.outcome || { ok: false, error: error.message || '这次操作没有完成。' }; }
        }
        if (outcome.retryable && ++scheduleRetries <= 2) repairingSchedule = true;
        else {
          if (outcome.retryable) outcome = { ...outcome, retryable: false,
            error: outcome.code === 'schedule_todos' ? outcome.error : '这份安排仍有需要调整的时段或时长，可以继续告诉我怎么改。' };
          finalOnly ||= !outcome.ok;
        }
        chat.messages.push({ role: 'tool', tool_call_id: tool.id, content: JSON.stringify(outcome) });
        // 只要求一张当天表的快捷操作到此即完成，页面直接展示草案。
        if (question?.intent === 'plan' && calls.length === 1 && outcome.ok && outcome.proposed) {
          chat.messages.push({ role: 'assistant', content: '已生成安排草案。', acknowledgement: true });
          return;
        }
        save();
        notify();
      }
    }
  } catch (error) {
    chat.error = stopping ? '已停止回复。已保存的操作结果保留在对话中。'
      : error.name === 'AbortError' || error.name === 'TimeoutError' ? '这次回复超时，可以继续重试。' : error.message;
  } finally {
    if (stopping && !chat.error) chat.error = '已停止后续操作，可以继续回复或发送新消息。';
    chat.busy = false;
    chat.activity = '';
    chat.partial = '';
    save();
    notify();
  }
}

export function stopChat() {
  stopping = true;
  controller?.abort();
}

function switchChat(next) {
  if (chat.messages.length || chat.draft.trim()) recentChats.unshift(activeChat());
  recentChats.splice(historyLimit);
  Object.assign(chat, next, { partial: '', activity: '' });
  save(); notify();
}

export function newChat() {
  if (!chat.busy) switchChat({ messages: [], draft: '', readOnly: false, intent: '', source: null, error: '' });
}

export function resumeChat(row) {
  if (chat.busy || !recentChats.includes(row)) return;
  recentChats.splice(recentChats.indexOf(row), 1);
  switchChat(row);
}

export function forgetChat(row) {
  if (!recentChats.includes(row)) return;
  recentChats.splice(recentChats.indexOf(row), 1);
  save(); notify();
}
