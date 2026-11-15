/** 入口：加载数据 → 启动路由。 */

import * as repo from './repo.js';
import * as router from './router.js';
import { syncTopbar } from './components/topbar.js';
import { toast } from './ui.js';
import { hasPendingFiles } from './drafts.js';
import { sharedMode, SignInRequired, openSignIn } from './sync.js';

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

  // 切回来时静默重新读一遍：另一个标签页改过数据也不至于看到旧内容
  const canRefresh = () => document.visibilityState === 'visible'
    && !document.querySelector('[data-dirty="true"], .sheet, [data-editing="true"], .project-list--selecting, .inbox-list--selecting')
    && !document.activeElement?.closest('input, textarea, select, .home-filter-control');
  let refreshing = false;
  let needsRefresh = false;
  const refreshExternal = async () => {
    if (refreshing || !canRefresh()) return;
    refreshing = true;
    try {
      const before = repo.revision();
      await repo.load();
      needsRefresh ||= repo.revision() !== before;
      if (needsRefresh && canRefresh()) {
        needsRefresh = false;
        await router.refresh();
      }
    } catch (err) {
      if (err instanceof SignInRequired && canRefresh()) openSignIn();
    } finally {
      refreshing = false;
    }
  };
  document.addEventListener('visibilitychange', refreshExternal);
  window.addEventListener('focus', refreshExternal);
  repo.onExternalChange(refreshExternal);
  if (sharedMode) {
    window.addEventListener('online', refreshExternal);
    window.setInterval(refreshExternal, 5000);
  }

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
