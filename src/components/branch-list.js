/** 父线下面的分支列表：一件事分成几路走时，这是每一路的入口。 */

import { el } from '../dom.js';
import { go } from '../router.js';
import { toast, promptDialog } from '../ui.js';
import { truncate, ymd, daysBetween, relative } from '../format.js';
import * as repo from '../repo.js';

const RANK = { active: 0, waiting: 1, done: 2 };

export function renderBranches(thread, { onChange } = {}) {
  const kids = (thread.children || []).slice().sort(
    (a, b) =>
      (RANK[a.status] ?? 0) - (RANK[b.status] ?? 0) ||
      (b.last_activity_at || '').localeCompare(a.last_activity_at || '')
  );

  const wrap = el('div', { class: 'branches' });
  for (const kid of kids) wrap.appendChild(branchRow(kid));

  wrap.appendChild(
    el('button', {
      class: 'branch-add',
      type: 'button',
      text: kids.length ? '＋ 再分一路' : '＋ 分一路',
      onClick: () => createBranch(thread.id, onChange),
    })
  );

  return wrap;
}

function branchRow(branch) {
  const meta = branchMeta(branch);

  return el('button', {
    class: `branch${branch.status === 'done' ? ' is-done' : ''}`,
    onClick: () => go(`/thread/${branch.id}`),
  }, [
    el('span', { class: 'branch__dot', dataset: { status: branch.status } }),
    el('div', { class: 'branch__main' }, [
      el('div', { class: 'branch__title', text: branch.title }),
      el('div', {
        class: 'branch__last',
        text: branch.last_entry ? truncate(repo.entryPreview(branch.last_entry), 46) : '还没有记录',
      }),
    ]),
    meta.text
      ? el('span', { class: 'branch__meta', dataset: { tone: meta.tone }, text: meta.text })
      : null,
    el('span', { class: 'branch__arrow', text: '›' }),
  ]);
}

/** 每一路最该让人看见的那一个数字 */
function branchMeta(branch) {
  if (branch.status === 'waiting') {
    const days = daysBetween(ymd(new Date(branch.waiting_since || branch.last_activity_at)), ymd());
    if (days >= 1) return { text: `已等 ${days} 天`, tone: days >= 3 ? 'warn' : '' };
    return { text: '今天开始等', tone: '' };
  }
  if (branch.status === 'done') return { text: '已完结', tone: '' };
  if (branch.open_todos) return { text: `${branch.open_todos} 件待办`, tone: '' };
  return { text: branch.last_entry ? relative(branch.last_activity_at) : '', tone: '' };
}

export async function createBranch(parentId, onChange) {
  const title = await promptDialog({
    title: '新建子事线',
    description: '给主事项下可单独推进的工作起个名字。',
    placeholder: '比如：附录整理',
    confirmText: '建立',
  });
  if (!title) return null;

  try {
    const t = await repo.createThread({ title, parent_id: parentId });
    toast(`已新建子事线「${t.title}」`);
    onChange?.();
    return t;
  } catch (err) {
    toast(err?.message || '没建成，再试一次');
    return null;
  }
}
