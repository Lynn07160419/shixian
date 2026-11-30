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
  model_rate_limit: '模型调用已达限额，请稍后重试或检查账户额度。',
  model_request: '模型没有接受这次请求，请检查接口地址和模型名称。',
  model_unavailable: '暂时连不上模型，可以稍后继续。',
  model_response: '这次模型回复不完整，可以继续重试。',
  model_protocol: '这份安排没有生成完成，可以继续回复重新整理。',
  conversation: '这段对话暂时无法继续，请开启新对话。',
  conversation_large: '这段对话较长，请开启新对话继续处理。',
};
const listeners = new Set();
export const chat = { messages: [], draft: '', busy: false, activity: '', partial: '', error: '', config: null };
let controller = null;
let stopping = false;

try {
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
  if (Array.isArray(saved.messages)) chat.messages = saved.messages;
  if (typeof saved.draft === 'string') chat.draft = saved.draft;
  const pending = new Map();
  for (const message of chat.messages) {
    for (const call of message.tool_calls || []) pending.set(call.id, call);
    if (message.role === 'tool') pending.delete(message.tool_call_id);
  }
  for (const id of pending.keys()) chat.messages.push({ role: 'tool', tool_call_id: id,
    content: JSON.stringify({ ok: false, cancelled: true, error: '页面重新打开，已停止未完成的操作，请核对当前记录。' }) });
  if (chat.messages.length && chat.messages.at(-1).role !== 'assistant') {
    chat.error = '上次对话尚未完成。可以继续回复，或发送新消息核对当前记录。';
  }
  if (chat.messages.at(-1)?.role === 'assistant' && hasProtocol(chat.messages.at(-1).content)) chat.error = errors.model_protocol;
} catch { /* A new conversation can still run when session storage is unavailable. */ }

function save() {
  try { sessionStorage.setItem(storageKey, JSON.stringify({ messages: chat.messages, draft: chat.draft })); }
  catch { /* Keep the active conversation in memory. */ }
}

function notify() { for (const listener of listeners) listener(chat); }

export function watchChat(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setChatDraft(value) { chat.draft = value; save(); }

export function markScheduleSaved(callId, schedule) {
  const message = chat.messages.find(row => row.role === 'tool' && row.tool_call_id === callId);
  if (!message) return;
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

async function requestReply(finalOnly) {
  controller = new AbortController();
  const requestController = controller;
  const timer = setTimeout(() => requestController.abort(), 120000);
  try {
    const response = await call('', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: chat.messages, final_only: finalOnly }), signal: controller.signal,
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

export async function sendChat(text) {
  const content = text.trim();
  if (!content || content.length > 12000 || chat.busy) return;
  if (!chat.config?.configured) throw new Error(errors.assistant_not_configured);
  chat.messages.push({ role: 'user', content, sent_at: new Date().toISOString() });
  chat.draft = '';
  save();
  return continueChat();
}

export async function continueChat() {
  if (chat.busy || !chat.messages.length) return;
  if (chat.messages.at(-1).role === 'assistant' && hasProtocol(chat.messages.at(-1).content)) {
    chat.messages.push({ role: 'user', content: '请继续处理上一条尚未完成的请求，重新整理安排；不要重复已经成功的操作。', sent_at: new Date().toISOString() });
    save();
  }
  stopping = false;
  chat.busy = true;
  chat.error = '';
  let finalOnly = false;
  let scheduleRetries = 0;
  let repairingSchedule = false;
  const repairTools = new Set(['get_timetable', 'get_schedules', 'get_records', 'query_classrooms', 'propose_schedule']);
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
        else if (repairingSchedule && !repairTools.has(tool.function.name)) {
          outcome = { ok: false, error: '正在调整安排，其他课表和记录没有改动。请先完成这份安排。' };
        }
        else {
          chat.activity = `正在${ACTION_LABELS[tool.function.name] || '处理'}…`;
          notify();
          try {
            await repo.load();
            if (stopping) outcome = { ok: false, cancelled: true, error: '操作已停止。' };
            else {
              outcome = await executeAssistantTool(tool, chat.config.tools, { expectedRevision: revision });
              if (outcome.modified) revision = repo.revision();
            }
          } catch (error) { outcome = error.outcome || { ok: false, error: error.message || '这次操作没有完成。' }; }
        }
        if (outcome.retryable && ++scheduleRetries <= 2) repairingSchedule = true;
        else {
          if (outcome.retryable) outcome = { ...outcome, retryable: false, error: '这份安排仍有需要调整的时段或时长，可以继续告诉我怎么改。' };
          finalOnly ||= !outcome.ok;
        }
        chat.messages.push({ role: 'tool', tool_call_id: tool.id, content: JSON.stringify(outcome) });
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

export function newChat() {
  if (chat.busy) return;
  chat.messages = [];
  chat.draft = '';
  chat.error = '';
  save();
  notify();
}
