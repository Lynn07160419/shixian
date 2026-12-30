/** 入口：加载数据 → 启动路由。 */

import * as repo from './repo.js';
import * as router from './router.js';
import { syncTopbar } from './components/topbar.js';
import { installShortcuts } from './components/quick-jump.js';
import { ymd } from './format.js';
import { toast } from './ui.js';
import { hasPendingFiles } from './drafts.js';
import { sharedMode, SignInRequired, openSignIn, watchSharedRevisions } from './sync.js';

const app = document.getElementById('app');

boot();

async function boot() {
  try {
    await repo.load();
  } catch (err) {
    if (err instanceof SignInRequired) openSignIn();
    else showFatal(err);
    return;
  }

  router.start(app);
  installShortcuts();

  const syncViewport = () => {
    const viewport = window.visualViewport;
    if (!viewport || viewport.scale !== 1) return;
    const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    document.documentElement.style.setProperty('--keyboard-inset', `${Math.round(inset)}px`);
    document.documentElement.style.setProperty('--visual-height', `${Math.round(viewport.height)}px`);
  };
  window.visualViewport?.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('scroll', syncViewport);
  syncViewport();

  window.addEventListener('scroll', syncTopbar, { passive: true });

  watchExternalChanges();

  window.addEventListener('error', (e) => {
    console.error(e.error || e.message);
  });

  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    toast(e.reason?.message || '操作没有完成，请再试一次');
  });
  window.addEventListener('beforeunload', (event) => {
    if (hasPendingFiles()) { event.preventDefault(); event.returnValue = ''; }
  });
}

function watchExternalChanges() {
  const canRefresh = () => document.visibilityState === 'visible'
    && !document.querySelector('.assistant-page[aria-busy="true"], .home-projects[aria-busy="true"]')
    && !document.querySelector('[data-dirty="true"], .sheet, [data-editing="true"], .project-list--selecting, .inbox-list--selecting, .todo__box[aria-busy], .is-completing')
    && !document.querySelector('.work-status--picker[aria-busy="true"], .work-status--picker[aria-expanded="true"]')
    && !document.activeElement?.closest('input, textarea, .choice-menu:not(.work-status-menu)');
  let refreshing = false;
  let pending = false;
  let needsRefresh = false;

  async function refreshExternal() {
    if (refreshing || (!pending && !needsRefresh) || !canRefresh()) return;
    refreshing = true;
    try {
      while ((pending || needsRefresh) && canRefresh()) {
        if (pending) {
          pending = false;
          const before = repo.revision();
          await repo.load();
          needsRefresh ||= repo.revision() !== before;
        }
        if (needsRefresh && canRefresh()) {
          needsRefresh = false;
          await router.refresh();
        }
      }
    } catch (err) {
      if (err instanceof SignInRequired && canRefresh()) openSignIn();
    } finally {
      refreshing = false;
    }
  }

  function queueRefresh() {
    pending = true;
    refreshExternal();
  }

  // 页面可能整夜不关。跨日后即使没有新记录也要更新日程和截止提示。
  let day = ymd();
  function checkDay() {
    const current = ymd();
    if (day === current) return;
    day = current;
    needsRefresh = true;
    refreshExternal();
  }
  setInterval(checkDay, 30000);
  document.addEventListener('visibilitychange', checkDay);
  document.addEventListener('visibilitychange', queueRefresh);
  window.addEventListener('focus', queueRefresh);
  repo.onExternalChange(queueRefresh);
  document.addEventListener('shixian:records-saved', () => {
    // 同标签页的慢保存可能在离开编辑页后才完成，内存修订号已更新。
    needsRefresh = true;
    refreshExternal();
  });

  // 不丢弃编辑期间收到的通知。草稿、弹窗或输入焦点解除后再刷新。
  const observer = new MutationObserver(refreshExternal);
  observer.observe(document.body, {
    subtree: true, childList: true, attributeFilter: ['class', 'data-dirty', 'data-editing', 'aria-busy', 'aria-expanded'],
  });
  document.addEventListener('focusout', () => {
    if (pending || needsRefresh) setTimeout(refreshExternal, 0);
  });
  if (!sharedMode) return;
  window.addEventListener('online', queueRefresh);
  watchSharedRevisions((revision) => {
    if (revision !== repo.revision()) queueRefresh();
  }, queueRefresh);
}

function showFatal(err) {
  console.error(err);
  app.replaceChildren(
    Object.assign(document.createElement('div'), {
      className: 'empty',
      style: 'padding-top:80px',
      textContent: '',
    })
  );
  const box = app.firstChild;
  const title = document.createElement('div');
  title.className = 'empty__title';
  title.textContent = sharedMode ? '暂时连不上同步服务' : '数据打不开';
  const hint = document.createElement('div');
  hint.className = 'empty__hint';
  hint.textContent = sharedMode ? '检查网络后重试。' : '浏览器可能禁用了本地存储（无痕模式常见）。换普通窗口再打开试试。';
  box.append(title, hint);
  if (sharedMode) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn--primary';
    retry.textContent = '重试';
    retry.addEventListener('click', () => location.reload());
    box.append(retry);
  }
}
