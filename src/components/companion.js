import { el } from '../dom.js';

// 空闲时跟着本地作息走。同一时段刷新、打字或收到流式回复都不轮播。
const hours = [
  [5, 'wish'], [7, 'wave'], [9, 'bread'], [11, 'hello'], [12, 'hungry'],
  [14, 'meal'], [16, 'tea'], [17, 'skate'], [18, 'hungry'], [20, 'meal'],
  [22, 'wink'], [24, 'wish'],
];

export function idleScene(hour) {
  return hours.find(([until]) => hour < until);
}

const filters = { active: 'ready', waiting: 'please', done: 'sing', attention: 'announce', all: 'wave' };
export function homeFace({ filter, selecting, urgent, pending }) {
  if (selecting) return 'challenge';
  if (filters[filter]) return filters[filter];
  if (urgent) return 'boxing';
  if (pending === 1) return 'focus';
  return null;
}

// 只看这次操作及结果，不分析聊天正文，也不把表情传给模型。
export function assistantFace({ question, result, busy, saving, error, drafting, matched }) {
  if (error) return error.startsWith('已停止') ? 'rush' : 'tear';
  if (saving) return 'focus';
  const intent = question?.intent;
  if (busy) {
    if (intent === 'plan') return question.source?.todos?.length === 1 ? 'aim' : 'laptop';
    if (intent === 'followups') return 'please';
    if (intent === 'weekly') return 'laptop';
    if (intent === 'gap') return 'focus';
    return 'think';
  }
  if (!question) return drafting ? 'hello' : null;
  if (result?.cancelled) return 'rush';
  if (result?.error) return 'puzzled';
  if (result?.saved || result?.modified) return 'cheer';
  if (result?.proposed) return 'ok';
  if (intent === 'gap') return matched ? 'hit' : 'puzzled';
  if (intent === 'priorities') return matched ? 'pick' : 'wink';
  if (intent === 'weekly') return 'wow';
  if (intent === 'followups') return 'announce';
  return question.source?.thread ? 'ready' : 'blush';
}

export function assistantReaction(action, patch) {
  switch (action) {
    case 'complete_thread': return 'cheer';
    case 'update_thread': return patch?.status === 'done' ? 'cheer' : null;
    case 'update_todo': return patch?.done ? 'cheer' : null;
    case 'create_thread': return 'wave';
    case 'add_todo': return 'ok';
    case 'record_entry': return 'wink';
    case 'attach_entries': return 'hit';
    default: return null;
  }
}

const stickerPath = '/api/shixian/assistant/stickers/';

function stickers() {
  const files = (document.querySelector('meta[name="shixian-stickers"]')?.content || '')
    .split(',').filter(name => /^[a-z][a-z0-9_-]{0,31}\.(png|jpg|webp)$/.test(name));
  return new Map(files.map(name => [name.split('.')[0], name]));
}

// 表情加载不阻塞保存和撤销。只显示这次操作对应的图，过期后不补播。
export function popCompanion(host, face) {
  const file = stickers().get(face);
  if (!file) return;
  const image = el('img', { alt: '' });
  image.draggable = false;
  const pop = el('span', {
    class: 'companion-pop', dataset: { face }, 'aria-hidden': 'true', hidden: true,
  }, [image]);
  const duration = face === 'cheer' ? 2000 : 1550;
  const controller = new AbortController();
  let timer = setTimeout(remove, 2500);
  function remove() {
    controller.abort();
    clearTimeout(timer);
    pop.remove();
  }
  // 用户接着做事时立即让开，保留原来的文字提示和撤销按钮。
  for (const event of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(event, remove, { capture: true, passive: true, signal: controller.signal });
  }
  image.addEventListener('error', remove, { once: true });
  image.addEventListener('load', () => {
    if (!pop.isConnected) return;
    clearTimeout(timer);
    pop.style.setProperty('--pop-duration', duration + 'ms');
    pop.hidden = false;
    timer = setTimeout(remove, duration);
  }, { once: true });
  host.appendChild(pop);
  image.src = stickerPath + file;
  return remove;
}

export function companion(signal) {
  const images = stickers();
  if (!images.size) return null;
  const node = el('img', { class: 'companion', alt: '' });
  node.draggable = false;
  let current, timer;
  function draw(name) {
    const file = images.get(name) || images.get('hello') || images.values().next().value;
    if (current === file) return;
    current = file;
    node.src = stickerPath + file;
  }
  node.addEventListener('load', () => {
    node.classList.toggle('companion--photo', current.endsWith('.jpg'));
    node.hidden = false;
  });
  node.addEventListener('error', () => { node.hidden = true; });

  // 同时只有一张图、一个到期时间。新的操作会取消上次的反馈。
  function show(face, reaction) {
    if (signal.aborted) return;
    clearTimeout(timer);
    if (reaction) {
      draw(reaction);
      timer = setTimeout(() => show(face), 3200);
      return;
    }
    if (face) return draw(face);
    const now = new Date();
    const [until, name] = idleScene(now.getHours());
    draw(name);
    const next = new Date(now);
    next.setHours(until, 0, 0, 0);
    timer = setTimeout(() => show(null), next - now);
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return { node, show };
}
