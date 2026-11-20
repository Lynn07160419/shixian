import { confirmDialog, toast } from '../ui.js';
import * as repo from '../repo.js';

export function confirmThreadDeletion(id) { return confirmThreadsDeletion([id]); }

export async function confirmThreadsDeletion(threadIds, { expectedRevision } = {}) {
  try {
    const impact = repo.threadDeletionImpact(threadIds);
    const { targets, ids, orphaned, todos, files } = impact;
    const single = targets.length === 1 ? targets[0] : null;
    const children = ids.size - targets.length;
    const scope = [
      children ? `${children} 条子事线` : '',
      todos.size ? `${todos.size} 项待办` : '',
      files.size ? `${files.size} 个事项附件` : '',
    ].filter(Boolean);
    const message = [
      single ? '' : targets.map((thread) => `「${thread.title}」`).join('、'),
      scope.length ? `同时删除${scope.join('、')}。` : '',
      orphaned.size ? `${orphaned.size} 条进展及其附件会移到收件箱。` : '',
    ].filter(Boolean).join('\n');
    const result = await confirmDialog({
      title: single
        ? `删除${single.parent_id ? '子事线' : children ? '整个事项' : '事项'}「${single.title}」？`
        : `删除所选的 ${targets.length} 件事项？`,
      message,
      confirmText: '删除', danger: true,
      onConfirm: async () => {
        try { return await repo.deleteThreads(threadIds, impact, { expectedRevision }); }
        catch (error) {
          await repo.load().catch(() => {});
          throw error;
        }
      },
    });
    if (!result) return false;
    toast(`已删除${single ? `「${single.title}」` : ` ${targets.length} 件事项`}${result.inbox ? `，${result.inbox} 条进展已移到收件箱` : ''}`);
    return true;
  } catch (error) {
    toast(error.message || '删除失败，请重试。');
    return false;
  }
}
