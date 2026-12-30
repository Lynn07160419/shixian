/** 顶部栏。 */

import { el } from '../dom.js';
import { companion } from './companion.js';
import { followLink, back as goBack } from '../router.js';
import * as repo from '../repo.js';
import { sharedMode } from '../sync.js';

export function topbar({ title = '事线', back = false, backFallback = null, actions = [], subtitle = null } = {}) {
  const bar = el('header', { class: 'topbar' });

  if (back) {
    bar.appendChild(
      el('button', { class: 'btn btn--ghost topbar__back', onClick: () => goBack(backFallback?.()) }, [
        '返回',
      ])
    );
    bar.appendChild(el('div', { class: 'grow' }, [
      el('div', { class: 'topbar__brand', text: title }),
    ]));
  } else {
    bar.appendChild(el('div', { class: 'grow' }, [
      el('div', { class: 'brand row' }, [
        el('img', { src: new URL('../../assets/icon.svg', import.meta.url).href, width: 32, height: 32, alt: '' }),
        el('span', { class: 'topbar__brand', text: title }),
        subtitle ? el('span', { class: 'topbar__sub', text: subtitle }) : null,
      ]),
    ]));
  }

  for (const action of actions) bar.appendChild(action);
  return bar;
}

export function homeNav(signal) {
  const link = (label, path, extra = null) => el('a', {
    class: 'home-nav__link', href: `#${path}`, dataset: { navKey: `home:${path}` },
    onClick: (event) => followLink(event, path),
  }, [el('span', { text: label }), extra]);
  const badge = el('span', { class: 'home-nav__count', 'aria-hidden': 'true' });
  const inbox = link('收件箱', '/inbox', badge);
  const assistant = sharedMode ? link('助手', '/assistant') : null;
  const buddy = assistant && companion(signal);
  if (buddy) assistant.prepend(buddy.node);
  const node = el('nav', { class: 'home-nav', 'aria-label': '首页导航' }, [
    assistant,
    link('搜索', '/search'), inbox,
    link(sharedMode ? '设置' : '设置与备份', '/settings'),
  ]);

  function updateInboxCount() {
    const count = repo.inboxCount();
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    inbox.setAttribute('aria-label', count ? `收件箱，${count} 条待归类` : '收件箱');
  }

  updateInboxCount();
  return { node, updateInboxCount, buddy };
}

/** 顶栏随页面滚动。滚动监听统一放在 main.js，这里只同步一次初始状态。 */
export function bindStickyTopbar() {
  syncTopbar();
}

export function syncTopbar() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  bar.classList.toggle('is-stuck', window.scrollY > 4);
}
