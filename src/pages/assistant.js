import { el, isComposing } from '../dom.js';
import { followLink } from '../router.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { chat, watchChat, setChatDraft, sendChat, continueChat, stopChat, newChat, readAssistantConfig, markScheduleSaved } from '../assistant.js';
import { scheduleDraftPreview } from '../components/schedule.js';
import { assistantText } from '../assistant-protocol.js';

let disconnect = null;

export function destroy() {
  disconnect?.();
  disconnect = null;
  stopChat();
}

function localPath(value) {
  return /^\/(?:thread\/\d+(?:\/(?:records|todos))?|inbox|search|settings|schedules|timetable)?(?:\?[\w%=&:.-]*)?$/.test(value);
}

function recordLink(label, path, key) {
  if (!localPath(path)) return el('span', { text: label });
  return el('a', { href: '#' + path, dataset: { navKey: key }, text: label,
    onClick: (event) => followLink(event, path) });
}

function richText(text) {
  const node = el('div', { class: 'assistant-message__text' });
  for (const paragraph of text.split(/\n\s*\n/)) {
    const line = el('p');
    const pattern = /\[([^\]\n]+)\]\(#(\/[^\s)]*)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
    let from = 0;
    for (const match of paragraph.matchAll(pattern)) {
      line.appendChild(document.createTextNode(paragraph.slice(from, match.index)));
      line.appendChild(match[1] ? recordLink(match[1], match[2], `assistant:${match[2]}`)
        : el(match[3] ? 'strong' : 'code', { text: match[3] || match[4] }));
      from = match.index + match[0].length;
    }
    line.appendChild(document.createTextNode(paragraph.slice(from)));
    node.appendChild(line);
  }
  return node;
}

export async function render() {
  const page = el('div', { class: 'overview-page assistant-page' });
  const log = el('div', { class: 'assistant-log', role: 'log', 'aria-label': '与事线的对话', 'aria-live': 'off' });
  const activity = el('p', { class: 'assistant-activity small muted', role: 'status' });
  const retry = el('button', { class: 'btn btn--primary', text: '继续回复', onClick: () => continueChat() });
  const errorText = el('p', { role: 'alert' });
  const error = el('div', { class: 'assistant-error' }, [errorText, retry]);
  const start = el('button', { class: 'btn btn--primary', text: '安排今天', onClick: () => send('给我今天一张完整的全天安排表，按几点到几点做什么列清楚，把课程、值班、我的任务、吃饭和休息都放在同一张表里。') });
  const unavailable = el('p', { class: 'small muted', text: '智能对话暂未启用。', hidden: true });
  const welcome = el('div', { class: 'assistant-welcome' }, [
    el('h1', { text: '每天一张安排表' }),
    el('p', { class: 'muted', text: '告诉我今天要做的事，或直接说要怎么调整。' }),
    start,
  ]);
  const input = el('textarea', {
    class: 'assistant-input', rows: 2, maxLength: 12000, placeholder: '问一问，或说说你要做的操作…',
    'aria-label': '向事线提问或操作记录', value: chat.draft,
    dataset: matchMedia('(min-width: 768px)').matches ? { initialFocus: 'true' } : {},
    onInput: () => { setChatDraft(input.value); sync(); fit(); },
    onKeydown: (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !isComposing(event) && !chat.busy && matchMedia('(pointer: fine)').matches) {
        event.preventDefault();
        send(input.value);
      }
    },
  });
  const sendButton = el('button', { class: 'btn btn--primary', type: 'submit', text: '发送' });
  const stop = el('button', { class: 'btn', type: 'button', text: '停止回复', onClick: () => stopChat() });
  const keyHint = el('span', { class: 'assistant-key-hint tiny faint' });
  const composer = el('form', { class: 'assistant-composer', onSubmit: (event) => { event.preventDefault(); send(input.value); } }, [
    input,
    el('div', { class: 'assistant-composer__bar' }, [
      keyHint,
      stop, sendButton,
    ]),
  ]);
  const dock = el('div', { class: 'dock assistant-dock' }, [composer]);
  const reset = el('button', { class: 'btn btn--sm', text: '新对话', onClick: () => { newChat(); input.value = ''; fit(); } });
  page.append(topbar({ back: true, title: '事线对话', actions: [reset] }), welcome, unavailable, log, activity, error, dock);
  let scheduled = false;
  let planViews = new Map();
  disconnect = watchChat(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; if (page.isConnected) paint(); });
  });

  function sync() {
    page.setAttribute('aria-busy', String(chat.busy));
    page.dataset.dirty = String(!!input.value.trim());
    sendButton.disabled = chat.busy || !input.value.trim() || !chat.config?.configured;
    stop.hidden = !chat.busy;
    sendButton.hidden = chat.busy;
    reset.hidden = !chat.messages.length;
    reset.disabled = chat.busy;
    keyHint.textContent = chat.busy ? '回复时可先写下一条消息' : 'Enter 发送 · Shift + Enter 换行';
  }
  function fit() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(150, Math.max(58, input.scrollHeight))}px`;
    page.style.setProperty('--assistant-dock-height', `${dock.offsetHeight}px`);
  }
  function paint() {
    const nearBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
    welcome.hidden = !!chat.messages.length;
    start.hidden = !chat.config?.configured;
    unavailable.hidden = !chat.config || chat.config.configured;
    activity.textContent = chat.busy ? chat.activity || '正在查看事线…' : '';
    activity.hidden = !activity.textContent;
    error.hidden = !chat.error;
    errorText.textContent = chat.error;
    retry.hidden = chat.busy || !chat.config?.configured;
    log.replaceChildren();
    // 每个日期只显示最新的一张草案，放在产生它的那一轮对话里。不同日期各留各的：
    // 先排今天、再排明天时，今天那张还没保存也不会被明天那张挤掉。
    const readTool = (message) => { try { return JSON.parse(message.content); } catch { return null; } };
    const latestCall = new Map();
    for (const message of chat.messages) {
      const result = message.role === 'tool' ? readTool(message) : null;
      if (result?.proposed && result.draft && !result.retryable) latestCall.set(result.draft.date, message.tool_call_id);
    }
    const views = new Map();
    for (const message of chat.messages) {
      if (message.role === 'tool') {
        const result = readTool(message);
        if (!result || result.retryable) continue;
        if (result.proposed && result.draft) {
          if (latestCall.get(result.draft.date) !== message.tool_call_id) continue;
          const key = message.tool_call_id + JSON.stringify(result.draft);
          const callId = message.tool_call_id;
          const view = planViews.get(key) || scheduleDraftPreview(result.draft, {
            saved: !!result.saved, onSaved: schedule => markScheduleSaved(callId, schedule),
          });
          view.setBusy(chat.busy);
          views.set(key, view);
          log.appendChild(view.node);
          continue;
        }
        if (!result.summary && !result.error) continue;
        const row = el('div', { class: 'assistant-result', dataset: { result: result.ok ? 'success' : result.cancelled ? 'cancelled' : 'error' } });
        row.appendChild(result.ok && result.path
          ? recordLink(result.summary + ' ›', result.path, `assistant:result:${message.tool_call_id}`)
          : el('span', { text: result.summary || result.error }));
        log.appendChild(row);
      } else if (message.content?.trim()) {
        log.appendChild(el('article', { class: `assistant-message assistant-message--${message.role}`,
          'aria-label': message.role === 'user' ? '你' : '事线助手' }, [richText(message.role === 'assistant' ? assistantText(message.content) : message.content)]));
      }
    }
    if (chat.partial) log.appendChild(el('article', { class: 'assistant-message assistant-message--assistant' }, [richText(assistantText(chat.partial, { partial: true }))]));
    planViews = views;
    if (input.value !== chat.draft) input.value = chat.draft;
    sync();
    fit();
    if (nearBottom && page.isConnected) requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  }
  async function send(text) {
    if (chat.busy || !text.trim()) return;
    if (!chat.config?.configured) return;
    await sendChat(text.trim());
  }
  paint();
  bindStickyTopbar(page);
  readAssistantConfig().catch((failure) => {
    if (!page.isConnected) return;
    chat.error = failure.message;
    paint();
  });
  requestAnimationFrame(() => { if (page.isConnected) fit(); });
  return page;
}
