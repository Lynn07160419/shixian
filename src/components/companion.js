import { el } from '../dom.js';

const files = (document.querySelector('meta[name="shixian-stickers"]')?.content || '')
  .split(',').filter(name => /^[a-z][a-z0-9_-]{0,31}\.(png|jpg|webp)$/.test(name));
const favorites = ['tea.png', 'skate.jpg', 'wink.png', 'hello.png'];
const choices = [...favorites.filter(name => files.includes(name)), ...files.filter(name => !favorites.includes(name))];
const key = 'shixian:companion:v1';
let current = choices[0];
try {
  const saved = localStorage.getItem(key);
  if (choices.includes(saved)) current = saved;
} catch { /* 隐私模式下仍可在本次使用中切换。 */ }

export function companion({ changeable = false } = {}) {
  if (!choices.length) return null;
  const pic = el('img', { class: 'companion', alt: '', loading: 'lazy' });
  const node = changeable && choices.length > 1 ? el('button', {
    type: 'button', class: 'assistant-pet', 'aria-label': '换个表情', title: '换个表情',
    onClick() {
      current = choices[(choices.indexOf(current) + 1) % choices.length];
      show();
      try { localStorage.setItem(key, current); } catch { /* 仅记在当前页。 */ }
    },
  }, [pic]) : pic;
  function show() {
    pic.classList.toggle('companion--photo', current.endsWith('.jpg'));
    pic.src = '/api/shixian/assistant/stickers/' + current;
  }
  pic.addEventListener('error', () => node.remove());
  show();
  return node;
}
