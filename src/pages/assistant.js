import { el, isComposing } from '../dom.js';
import { toast, showReaction } from '../ui.js';
import { topbar, bindStickyTopbar } from '../components/topbar.js';
import { assistantFace, companion } from '../components/companion.js';
import { choiceMenu } from '../components/choice-menu.js';
import { answerTools, richText, recordLink } from '../components/assistant-message.js';
import { welcomePanel, showHistory } from '../components/assistant-prompts.js';
import {
  chat, watchChat, setChatDraft, sendChat, continueChat, stopChat, newChat, resumeChat, recentChats,
  setReviewMode, readAssistantConfig, markScheduleSaved, reviseScheduleDraft,
} from '../assistant.js';
import { scheduleDraftPreview } from '../components/schedule.js';
import { assistantText } from '../assistant-protocol.js';
import { takeAssistantLaunch } from '../components/ask.js';

let controller = null;

export function destroy() {
  controller?.abort();
  controller = null;
  if (chat.busy && !chat.messages.findLast(row => row.role === 'user')?.read_only) stopChat();
}

export async function render({ locating = true } = {}) {
  controller = new AbortController();
  const { signal } = controller;
  const page = el('div', { class: 'overview-page assistant-page' });
  const log = el('div', { class: 'assistant-log', role: 'log', 'aria-label': '与事线的对话', 'aria-live': 'off' });
  const activity = el('p', { class: 'assistant-activity small muted', role: 'status' });
  const retry = el('button', { class: 'btn btn--primary', text: '继续回复', onClick: () => {
    follow = true;
    if (chat.messages.length && chat.config?.configured) continueChat();
    else configure();
  } });
  const errorText = el('p', { role: 'alert' });
  const error = el('div', { class: 'assistant-error' }, [errorText, retry]);
  const unavailable = el('p', { class: 'small muted', text: '智能对话暂未启用。', hidden: true });
  const launch = takeAssistantLaunch();
  const welcome = welcomePanel(ask, signal);

  function ask(prompt, options) {
    if (chat.busy || draftBusy) return;
    if (!chat.config?.configured) return toast('助手尚未连接');
    if (prompt.length > input.maxLength) return toast('待办太多，请筛选后再排时间。');
    follow = true;
    sendChat(prompt, options);
    paint();
  }
  const input = el('textarea', {
    class: 'assistant-input', rows: 1, maxLength: 12000,
    'aria-label': '向事线提问或操作记录', value: chat.draft,
    dataset: matchMedia('(min-width: 768px)').matches ? { initialFocus: 'true' } : {},
    onInput: () => { setChatDraft(input.value); sync(); fit(); },
    onKeydown: event => {
      if (event.key === 'Enter' && !event.shiftKey && !isComposing(event) && !chat.busy && matchMedia('(pointer: fine)').matches) {
        event.preventDefault(); send();
      }
    },
  });
  const sendButton = el('button', { class: 'btn btn--primary', type: 'submit', text: '发送' });
  const stop = el('button', { class: 'btn', type: 'button', text: '停止回复', onClick: () => stopChat() });
  const mode = choiceMenu({ label: '助手权限', choices: [['view', '只读'], ['act', '允许操作']],
    onSelect: value => {
      setReviewMode(value === 'view');
      toast(value === 'view' ? '助手只能查询、提建议和拟草案' : '助手可以按你的要求操作记录');
    } });
  const composer = el('form', { class: 'assistant-composer', onSubmit: event => { event.preventDefault(); send(); } }, [
    input, mode.node, stop, sendButton,
  ]);
  const jump = el('button', { class: 'chat-jump', hidden: true, onClick: toLatest }, ['回到最新']);
  const dock = el('div', { class: 'dock assistant-dock' }, [jump, composer]);
  const history = el('button', { class: 'btn btn--sm', text: '历史', 'aria-haspopup': 'dialog',
    onClick: () => showHistory(row => switchTo(row)) });
  const reset = el('button', { class: 'btn btn--sm', text: '新对话', onClick: () => switchTo() });
  const header = topbar({ back: true, title: '事线助手', actions: [history, reset] });
  const title = header.querySelector('.topbar__brand');
  const buddy = companion(signal);
  page.append(header, welcome.node, unavailable, log, activity, error, dock);

  let turn = {};
  let scheduled = false;
  let draftBusy = false;
  let planViews = new Map();
  let renderedCount = -1, lastMessage = null;
  let follow = locating;
  let previousY = 0;
  window.addEventListener('scroll', () => {
    const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 85;
    if (bottom) follow = true;
    else if (window.scrollY < previousY) follow = false;
    previousY = window.scrollY;
    jump.hidden = bottom || !chat.messages.length;
  }, { passive: true, signal });
  const unwatch = watchChat(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; if (page.isConnected) paint(); });
  });
  signal.addEventListener('abort', unwatch, { once: true });

  function toLatest() {
    follow = true;
    jump.hidden = true;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    previousY = window.scrollY;
  }
  function switchTo(row) {
    if (chat.busy || draftBusy) return;
    if (row) resumeChat(row);
    else newChat();
    follow = true;
    renderedCount = -1;
    paint();
    if (matchMedia('(pointer: fine) and (min-width: 768px)').matches) input.focus({ preventScroll: true });
  }
  function sync() {
    const busy = chat.busy || draftBusy;
    if (buddy) {
      const host = chat.messages.length ? title : welcome.node;
      if (buddy.node.parentNode !== host) host.prepend(buddy.node);
      buddy.show(assistantFace({ ...turn, busy: chat.busy, saving: draftBusy, error: chat.error, drafting: !!input.value.trim() }));
    }
    page.setAttribute('aria-busy', String(busy));
    page.dataset.dirty = String(!!input.value.trim());
    sendButton.disabled = busy || !input.value.trim() || !chat.config?.configured;
    stop.hidden = !chat.busy;
    sendButton.hidden = chat.busy || !input.value.trim();
    reset.hidden = !chat.messages.length;
    history.hidden = !recentChats.length;
    history.disabled = reset.disabled = busy;
    mode.setValue(chat.readOnly ? 'view' : 'act');
    mode.button.disabled = busy;
    mode.node.hidden = busy || !input.value.trim();
    for (const button of welcome.start.children) button.disabled = busy;
    for (const button of log.querySelectorAll('.answer-plan')) button.disabled = busy;
    retry.disabled = busy;
    input.placeholder = chat.messages.length ? '继续问…' : '问事线…';
    for (const view of planViews.values()) view.setBusy(busy);
  }
  function fit() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(150, Math.max(44, input.scrollHeight))}px`;
    page.style.setProperty('--assistant-dock-height', `${dock.offsetHeight}px`);
  }
  function paint() {
    const showWelcome = !chat.messages.length;
    const refreshWelcome = showWelcome && (welcome.node.hidden || renderedCount === -1);
    welcome.node.hidden = !showWelcome;
    page.dataset.empty = String(showWelcome);
    if (refreshWelcome) welcome.update();
    const destination = showWelcome ? welcome.node : dock;
    if (welcome.start.parentNode !== destination) {
      if (showWelcome) welcome.node.append(welcome.start);
      else dock.insertBefore(welcome.start, composer);
    }
    welcome.start.hidden = !chat.config?.configured;
    unavailable.hidden = !chat.config || chat.config.configured;
    activity.textContent = chat.busy ? chat.activity || '正在查看事线…' : '';
    activity.hidden = !activity.textContent;
    error.hidden = !chat.error;
    errorText.textContent = chat.error;
    retry.hidden = chat.busy;
    retry.textContent = chat.messages.length && chat.config?.configured ? '继续回复' : '重新连接';
    if (renderedCount !== chat.messages.length || lastMessage !== chat.messages.at(-1)) {
      renderHistory();
      renderedCount = chat.messages.length;
      lastMessage = chat.messages.at(-1);
    }
    log.querySelector('.assistant-partial')?.remove();
    if (chat.partial && !log.querySelector('.schedule-draft:last-child')) log.append(el('article', { class: 'assistant-partial assistant-message assistant-message--assistant' },
      [richText(assistantText(chat.partial, { partial: true }))]));
    if (input.value !== chat.draft) input.value = chat.draft;
    sync(); fit();
    if (follow && page.isConnected && !showWelcome) toLatest();
    if (showWelcome) jump.hidden = true;
  }
  function renderHistory() {
    // 同一天只显示最新草案。工具调用编号只在单次请求内唯一，跨轮次用消息对象区分。
    const results = new Map(), latest = new Map(), views = new Map();
    for (const message of chat.messages) {
      if (message.role !== 'tool') continue;
      let result;
      try { result = JSON.parse(message.content); } catch { continue; }
      if (!result || result.retryable) continue;
      results.set(message, result);
      if (result.proposed && result.draft) latest.set(result.draft.date, message);
    }
    const fragment = document.createDocumentFragment();
    turn = {};
    for (const [i, message] of chat.messages.entries()) {
      const key = 'assistant:' + i;
      if (message.role === 'tool') {
        const result = results.get(message);
        if (!result) continue;
        turn.result = result;
        turn.tool = message;
        if (result.proposed && result.draft) {
          if (latest.get(result.draft.date) !== message) continue;
          const view = planViews.get(message) || scheduleDraftPreview(result.draft, {
            saved: !!result.saved, basedOn: result.basedOn,
            onSaved: schedule => {
              markScheduleSaved(message, schedule);
              if (turn.tool === message) turn.result.saved = true;
              if (page.isConnected) showReaction('wow');
            },
            onEdit: draft => reviseScheduleDraft(message, draft),
            onBusy: busy => { draftBusy = busy; sync(); },
          });
          views.set(message, view);
          fragment.append(view.node);
          continue;
        }
        if (!result.summary && !result.error) continue;
        const row = el('div', { class: 'assistant-result', dataset: { result: result.ok ? 'success' : result.cancelled ? 'cancelled' : 'error' } });
        row.append(result.ok && result.path
          ? recordLink(result.summary, result.path, key)
          : el('span', { text: result.summary || result.error }));
        fragment.append(row);
      } else if (message.content?.trim()) {
        const user = message.role === 'user';
        if (user) turn = { question: message };
        const previous = results.get(chat.messages[i - 1]);
        if (!user && (message.acknowledgement || message.tool_calls?.length && message.content.length <= 40)) continue;
        if (!user && previous?.proposed && message.content.length <= 40 && /^(?:已(?:按|生成|更新|排好|调整|安排)|安排好了|排好了|草案已|草稿已)/.test(message.content) &&
            !/未能|排不下|不够|不足|无法|冲突|没排|未排|剩余任务|未安排|没法|未列入|不下|未纳入/.test(message.content)) continue;
        const body = user ? el('div', { class: 'assistant-message__text', text: message.label || message.content }) : richText(assistantText(message.content), key);
        if (buddy && !user && body.querySelector('[data-linked-todo]')) turn.matched = true;
        const showTools = !user && !previous?.proposed && !(previous?.ok && body.textContent.length < 40);
        fragment.append(el('article', { class: `assistant-message assistant-message--${message.role}`,
          'aria-label': user ? '你' : '事线助手' }, [body, showTools ? answerTools(body, ask, turn.question) : null]));
      }
    }
    log.replaceChildren(fragment);
    planViews = views;
  }
  function send() {
    const text = input.value.trim();
    if (chat.busy || draftBusy || !text || !chat.config?.configured) return;
    follow = true;
    if (matchMedia('(pointer: coarse)').matches) input.blur();
    sendChat(text);
    input.value = chat.draft;
    paint();
  }
  async function configure() {
    try {
      if (chat.error && !chat.config?.configured) chat.error = '';
      const config = await readAssistantConfig();
      if (launch && config.configured && !signal.aborted && !chat.busy &&
          !chat.messages.length && chat.draft === launch.prompt && chat.readOnly && input.value === launch.prompt) {
        setChatDraft('', { readOnly: true });
        ask(launch.prompt, launch.options);
      }
    } catch (failure) {
      if (!page.isConnected) return;
      chat.error = failure.message;
      paint();
    }
  }
  paint();
  bindStickyTopbar(page);
  configure();
  requestAnimationFrame(() => {
    if (!page.isConnected) return;
    fit();
    if (follow && chat.messages.length) toLatest();
    else previousY = window.scrollY;
  });
  return page;
}
