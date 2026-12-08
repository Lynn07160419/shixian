/** 当前标签页的草稿；文字保存在会话中，附件只暂存在内存。 */
const drafts = new Map();
const targets = new Map();
const infoDrafts = new Map();

/** 基本信息草稿按记录身份隔离，刷新或重新登录后仍可继续编辑。 */
export function getInfoDraft(key) {
  if (!infoDrafts.has(key)) {
    let stored = {};
    try { stored = JSON.parse(sessionStorage.getItem(`shixian:info-draft:${key}`) || '{}'); } catch { /* 会话存储不可用时仍保留内存草稿 */ }
    infoDrafts.set(key, cleanInfoDraft(stored));
  }
  return infoDrafts.get(key);
}
export function saveInfoDraft(key, value) {
  const draft = cleanInfoDraft(value);
  infoDrafts.set(key, draft);
  try {
    if (Object.keys(draft).length) sessionStorage.setItem(`shixian:info-draft:${key}`, JSON.stringify(draft));
    else sessionStorage.removeItem(`shixian:info-draft:${key}`);
  } catch { /* 当前页面仍保留草稿 */ }
}
function cleanInfoDraft(value) {
  return Object.fromEntries(['title', 'due_date', 'counterpart']
    .filter(key => typeof value?.[key] === 'string').map(key => [key, value[key]]));
}
export function getDraft(key) {
  if (!drafts.has(key)) {
    let saved = {};
    try { saved = JSON.parse(sessionStorage.getItem(`shixian:draft:${key}`) || '{}'); } catch { /* 存储受限时仍可录入 */ }
    let threadIds = Array.isArray(saved.threadIds) ? saved.threadIds : [];
    // 旧版的待办模式单独记归属。恢复当时输入框里显示的选择。
    if (key === 'home' && saved.mode === 'todo') {
      threadIds = Number.isSafeInteger(saved.todoThreadId) ? [saved.todoThreadId] : [];
    }
    drafts.set(key, {
      content: typeof saved.content === 'string' ? saved.content : '',
      threadIds,
      occurredAt: saved.occurredAt || null,
      dueDate: typeof saved.dueDate === 'string' ? saved.dueDate : '',
      missingFiles: Number.isSafeInteger(saved.fileCount) && saved.fileCount > 0 ? saved.fileCount : 0,
      files: [],
    });
  }
  return drafts.get(key);
}
export function saveDraft(key, draft) {
  try {
    const { content, threadIds, occurredAt, dueDate } = draft;
    const fileCount = draft.files.length || draft.missingFiles || 0;
    if (content || threadIds.length || occurredAt || dueDate || fileCount) {
      sessionStorage.setItem(`shixian:draft:${key}`, JSON.stringify({ content, threadIds, occurredAt, dueDate, fileCount }));
    }
    else sessionStorage.removeItem(`shixian:draft:${key}`);
  } catch { /* 当前页面仍保留草稿 */ }
}
export function hasDraft(key) {
  const draft = getDraft(key);
  return !!(draft.content.trim() || draft.occurredAt || draft.files.length || draft.missingFiles);
}
export function getDraftTarget(id) {
  if (targets.has(id)) return targets.get(id);
  try { return Number(sessionStorage.getItem(`shixian:draft-target:${id}`)) || null; }
  catch { return null; }
}
export function saveDraftTarget(id, target) {
  targets.set(id, target);
  try { sessionStorage.setItem(`shixian:draft-target:${id}`, String(target)); }
  catch { /* 当前页面仍保留选择 */ }
}
export function hasPendingFiles() {
  return [...drafts.values()].some((draft) => draft.files.length);
}
