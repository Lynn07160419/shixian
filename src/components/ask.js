import { chat, setChatDraft } from '../assistant.js';
import { go } from '../router.js';
import { confirmDialog } from '../ui.js';

/** 只准备问题，用户可以继续改。已有草稿时交给用户选择。 */
export async function askAssistant(prompt) {
  if (chat.draft.trim() && chat.draft !== prompt) {
    const replace = await confirmDialog({
      title: '对话里还有一条草稿',
      message: chat.draft, confirmText: '替换草稿',
    });
    if (!replace) return;
  }
  setChatDraft(prompt);
  go('/assistant');
}
