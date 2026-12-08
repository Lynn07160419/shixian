/** 事线多选器：搜索 + 勾选 + 就地新建。 */

import { el, icon, debounce, isComposing } from '../dom.js';
import { sheet, toast } from '../ui.js';
import * as repo from '../repo.js';
import { recentThreadIds } from './quick-jump.js';

/**
 * @param {object} opts
 * @param {number[]} opts.selected 已选中的事线 id
 * @param {string} opts.seed 用录入内容做初始联想
 * @param {boolean} opts.single 为待办选择一个归属，也可留在首页
 * @returns {Promise<number[]|null>} 取消返回 null
 */
export function pickThreads({ selected = [], seed = '', title = '挂到哪条事线', classify = false, single = false } = {}) {
  return new Promise((resolve) => {
    const chosen = new Set(selected.map(Number));
    const pending = new Map();
    const canClear = !classify && (single || selected.length > 0);
    let settled = false;
    let saving = false;

    const list = el('div');
    const confirmBtn = el('button', { class: 'btn btn--primary grow' });
    const error = el('p', { class: 'form-error', role: 'alert' });

    const s = sheet({
      title,
      description: single ? '' : '可多选。一条消息同时影响好几件事时就都挂上。',
      footer: ({ close }) =>
        el('div', { class: 'row' }, [
          el('button', { class: 'btn', text: '取消', onClick: () => { finish(null); close(); } }),
          confirmBtn,
        ]),
      onClose: () => finish(null),
    });

    const input = el('input', {
      class: 'field',
      type: 'search',
      placeholder: single ? '搜事项名称' : '搜事线名字，或直接新建',
      value: seed || '', 'aria-label': single ? '搜索事项' : '搜索或新建事线',
    });

    s.body.appendChild(el('div', { class: 'picker__search' }, [input]));
    s.body.append(list, error);
    s.body.appendChild(el('div', { style: { height: '8px' } }));

    function render(focusKey = null) {
      const keyword = input.value.trim();
      list.replaceChildren();
      const rows = repo.searchThreads(keyword, 100, { includeDone: !!keyword && !single });
      if (!keyword) {
        const seen = new Set(rows.map((t) => t.id));
        for (const parent of repo.listThreads()) for (const child of parent.children) {
          if (child.status !== 'done' && !seen.has(child.id)) rows.push(child);
        }
        // 刚打开过的事最可能就是要归进去的那件：排到最前面，其余保持原来的顺序。
        const order = new Map(recentThreadIds().map((threadId, index) => [threadId, index]));
        const rank = (t) => (order.has(t.id) ? order.get(t.id) : Number.MAX_SAFE_INTEGER);
        rows.sort((a, b) => rank(a) - rank(b));
      }

      for (const [key, name] of pending) {
        list.appendChild(el('button', {
          class: 'pick-row', type: 'button', 'aria-pressed': 'true', disabled: saving,
          dataset: { choiceKey: `new:${key}` }, onClick: () => { pending.delete(key); render(); input.focus(); },
        }, [
          el('span', { class: 'pick-row__title', text: name }),
          el('span', { class: 'tiny muted', text: '确认后新建' }),
          el('span', { class: 'pick-row__mark', html: icon.check }),
        ]));
      }

      for (const t of rows) {
        const on = chosen.has(t.id);
        const key = `thread:${t.id}`;
        list.appendChild(
          el('button', {
            class: 'pick-row',
            type: 'button', disabled: saving, dataset: { choiceKey: key },
            'aria-pressed': String(on),
            onClick: () => {
              if (chosen.has(t.id)) chosen.delete(t.id);
              else select(t.id);
              render(key);
            },
          }, [
            el('span', { class: 'pick-row__title', text: repo.parentOf(t.id) ? `${repo.parentOf(t.id).title} / ${t.title}` : t.title }),
            t.open_todos ? el('span', { class: 'tag', text: `${t.open_todos} 待办` }) : null,
            el('span', { class: 'pick-row__mark', html: icon.check }),
          ])
        );
      }

      const keywordKey = keyword.toLowerCase();
      if (!single && keyword && !pending.has(keywordKey) && !rows.some((t) => t.title.toLowerCase() === keywordKey)) {
        list.appendChild(
          el('button', {
            class: 'pick-row',
            type: 'button', disabled: saving,
            onClick: () => {
              pending.set(keywordKey, keyword);
              input.value = '';
              render(`new:${keywordKey}`);
            },
          }, [
            el('span', { class: 'pick-row__title', style: { color: 'var(--accent)' }, text: `新建事线「${keyword}」` }),
            el('span', { class: 'pick-row__mark', html: icon.plus }),
          ])
        );
      }

      if (!rows.length && !pending.size && (single || !keyword)) {
        list.appendChild(el('div', { class: 'empty' }, [
          el('div', { class: 'empty__title', text: keyword ? '没有找到事项' : single ? '还没有在办事项' : '还没有事线' }),
          single ? null : el('div', { class: 'empty__hint', text: '在上面输入框里打件事的名字，就能新建一条。' }),
        ]));
      }

      const count = chosen.size + pending.size;
      input.disabled = saving;
      confirmBtn.disabled = saving || (!count && !canClear);
      if (single) confirmBtn.textContent = count ? '确认归属' : '留在首页';
      else if (saving) confirmBtn.textContent = '正在建立…';
      else if (pending.size) confirmBtn.textContent = `${classify ? '新建并归类' : '新建并选中'}（${count}）`;
      else if (count) confirmBtn.textContent = `${classify ? '归到' : '选中'} ${count} 条事线`;
      else confirmBtn.textContent = canClear ? '清除归属' : '先选事线';
      if (focusKey) [...list.children].find((node) => node.dataset.choiceKey === focusKey)?.focus({ preventScroll: true });
    }

    input.addEventListener('input', debounce(() => render(), 120));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !isComposing(e)) {
        e.preventDefault();
        const first = repo.searchThreads(input.value.trim(), 1)[0];
        if (first && !chosen.has(first.id)) {
          select(first.id);
          input.value = '';
          render();
        }
      }
    });

    function select(id) {
      if (single) chosen.clear();
      chosen.add(id);
    }

    render();
    setTimeout(() => input.focus(), 80);

    function finish(value) {
      if (settled) return;
      settled = true;
      resolve(value);
      s.close();
    }

    confirmBtn.addEventListener('click', async () => {
      if (confirmBtn.disabled) return;
      if (!pending.size) { finish([...chosen]); return; }
      saving = true;
      error.textContent = '';
      render();
      try {
        const { created } = await repo.createThreads([...pending.values()]);
        for (const [key, name] of pending) {
          const target = created.find((t) => t.title.toLowerCase() === key)
            || repo.searchThreads(name, 100, { includeDone: true }).find((t) => t.title.toLowerCase() === key);
          if (!target) throw new Error(`找不到「${name}」，请重试`);
          chosen.add(target.id);
        }
        finish([...chosen]);
      } catch (err) { error.textContent = err.message; }
      finally { saving = false; if (s.panel.isConnected) render(); }
    });
  });
}

/** 让用户确认「一条记录挂在哪些线」时用的小标签组 */
export function threadTags(threads, onRemove) {
  return threads.map((t) =>
    el('span', { class: 'tag tag--accent' }, [
      t.title,
      onRemove ? el('button', { class: 'chip__x', html: icon.x, 'aria-label': '移除', onClick: () => onRemove(t) }) : null,
    ])
  );
}

export { toast };
