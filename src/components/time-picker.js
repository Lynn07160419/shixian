/**
 * 「这条是什么时候的事」选择器。
 *
 * 默认所有记录都按「现在」算。但真实场景里常常是隔了一两天才想起来补记，
 * 如果还按录入时间排，时间线就乱了 —— 所以录入时要能指定发生时间。
 */

import { el } from '../dom.js';
import { sheet } from '../ui.js';
import { toLocalInput } from '../format.js';

/** @returns {Promise<string|null>} ISO 字符串，取消返回 null */
export function pickOccurredAt({ value = null, title = '这条是什么时候的事？' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let activeChip = null;

    const settle = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };

    const input = el('input', {
      type: 'datetime-local', 'aria-label': '具体发生时间',
      class: 'field',
      value: toLocalInput(value || new Date()),
    });

    const err = el('div', {
      class: 'tiny',
      style: { color: 'var(--danger)', paddingTop: '7px', display: 'none' },
      text: '还没选时间',
    });

    const s = sheet({
      title,
      description: '补记前面的事就选那时候，它会插到时间线上该在的位置。',
      footer: ({ close }) =>
        el('div', { class: 'row' }, [
          el('button', { class: 'btn grow', text: '取消', onClick: () => { settle(null); close(); } }),
          el('button', {
            class: 'btn btn--primary grow',
            text: '就用这个时间',
            onClick: () => {
              if (!input.value) {
                err.style.display = 'block';
                input.focus();
                return;
              }
              const d = new Date(input.value);
              if (Number.isNaN(d.getTime())) {
                err.style.display = 'block';
                return;
              }
              settle(d.toISOString());
              close();
            },
          }),
        ]),
      onClose: () => settle(null),
    });

    const chips = el('div', { class: 'when-quick' });
    const quick = (label, date) => {
      const btn = el('button', { class: 'when-quick__item', type: 'button', text: label });
      btn.addEventListener('click', () => {
        input.value = toLocalInput(date());
        err.style.display = 'none';
        for (const b of chips.children) b.classList.remove('is-on');
        btn.classList.add('is-on');
        activeChip = btn;
      });
      return btn;
    };

    const minus = (mins) => () => new Date(Date.now() - mins * 60000);
    const minusDays = (n) => () => {
      const d = new Date();
      d.setDate(d.getDate() - n);
      return d;
    };

    chips.appendChild(quick('现在', minus(0)));
    chips.appendChild(quick('1 小时前', minus(60)));
    chips.appendChild(quick('昨天', minusDays(1)));
    chips.appendChild(quick('前天', minusDays(2)));

    input.addEventListener('input', () => {
      err.style.display = 'none';
      activeChip?.classList.remove('is-on');
      activeChip = null;
    });

    s.body.appendChild(el('div', { class: 'field-label', text: '具体时间' }));
    s.body.appendChild(input);
    s.body.appendChild(err);
    s.body.appendChild(chips);
    s.body.appendChild(
      el('div', {
        class: 'tiny faint',
        style: { paddingBottom: '10px', lineHeight: '1.7' },
        text: '记不清几点，可以估一个。',
      })
    );
  });
}
