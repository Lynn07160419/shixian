import { el, glyph, isComposing } from '../dom.js';
import * as repo from '../repo.js';
import { groupTasks } from '../planning.js';
import { confirmDialog } from '../ui.js';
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
  return /^\/(?:thread\/\d+(?:\/(?:records|todos))?|inbox|tasks|search|settings|schedules|timetable)?(?:\?[\w%=&:.-]*)?$/.test(value);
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
  const unavailable = el('p', { class: 'small muted', text: '智能对话暂未启用。', hidden: true });
  const groups = groupTasks(repo.listTodos());
  const urgent = groups.overdue.length + groups.today.length;
  const waiting = repo.listThreads().flatMap(t => t.children.length ? t.children : [t]).filter(t => t.status === 'waiting');
  const prompts = [
    ['calendar', '安排今天', '合并课表和待办', '给我一张今天的全天安排表，保留已有安排、课程和值班。结合待办的截止日安排接下来的任务，给吃饭和休息留时间。'],
    ['tasks', '先做什么', urgent ? `${urgent} 项待办到期或逾期` : '从在办事项中挑出前三件', '请结合截止日、近期进展和今天剩下的时间，建议先做哪三件事。每件给出一个具体的下一步和原记录链接，只给建议。'],
    ['clock', '跟进回复', waiting.length ? `${waiting.length} 条事线在等回复` : '查找还没收到的回复', '请按已等待的时间列出还在等回复的事，核对最新进展，写出需要跟进的人和一条能直接用的询问草稿。只起草，保留原记录。'],
    ['history', '回顾最近一周', '看做完了什么、还差什么', '请按主事项整理最近七天的进展和完成的待办，标出还没解决的问题和下一步。给出原记录链接，只做回顾。'],
  ];
  const start = el('div', { class: 'assistant-intents' }, prompts.map(([mark, title, hint, prompt]) =>
    el('button', { type: 'button', onClick: () => prepare(prompt) }, [
      glyph(mark), el('span', { text: title }), el('small', { text: hint }), glyph('arrow'),
    ])));
  const welcome = el('div', { class: 'assistant-welcome' }, [
    el('h1', { text: '今天想做什么？' }),
    el('p', { class: 'muted', text: '选一个问题改改再发，或直接写下你的想法。' }), start,
  ]);
  async function prepare(prompt) {
    if (input.value.trim() && input.value !== prompt && !await confirmDialog({
      title: '替换还没发出的草稿？', message: input.value, confirmText: '替换草稿',
    })) return;
    input.value = prompt;
    setChatDraft(prompt); sync(); fit(); input.focus();
  }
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
  const reset = el('button', { class: 'btn btn--sm', text: '新对话', onClick: async () => {
    if (!await confirmDialog({ title: '开启新对话？', message: '当前对话和未发出的草稿会清空。已保存的事项和安排会保留。', confirmText: '开启新对话' })) return;
    newChat(); input.value = ''; fit(); input.focus();
  } });
  page.append(topbar({ back: true, title: '事线对话', actions: [reset] }), welcome, unavailable, log, activity, error, dock);
  let scheduled = false;
  let planViews = new Map();
  let renderedCount = -1;
  let lastMessage = null;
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
    // 流式回复只更新正在生成的段落，避免每个字都重建整段历史和已确认的安排表。
    if (renderedCount !== chat.messages.length || lastMessage !== chat.messages.at(-1)) {
      renderHistory();
      renderedCount = chat.messages.length;
      lastMessage = chat.messages.at(-1);
    }
    log.querySelector('.assistant-partial')?.remove();
    if (chat.partial) log.appendChild(el('article', { class: 'assistant-partial assistant-message assistant-message--assistant' }, [richText(assistantText(chat.partial, { partial: true }))]));
    for (const view of planViews.values()) view.setBusy(chat.busy);
    if (input.value !== chat.draft) input.value = chat.draft;
    sync(); fit();
    if (nearBottom && page.isConnected) requestAnimationFrame(() => {
      if (page.isConnected) window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    });
  }
  function renderHistory() {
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
            saved: !!result.saved, basedOn: result.basedOn, onSaved: schedule => markScheduleSaved(callId, schedule),
          });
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
    planViews = views;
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
