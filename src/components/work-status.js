import { el } from '../dom.js';
import * as repo from '../repo.js';
import { toast } from '../ui.js';

export const STATUS_LABEL = { active: '推进中', waiting: '等回复', done: '已完结' };

export function editWorkStatus(thread, onChange) {
  const group = el('div', {
    class: 'work-status-options', role: 'group', 'aria-label': `${thread.title}的状态`,
    dataset: { editStatus: String(thread.id) },
  }, [el('span', { class: 'work-status-options__label', text: '状态' })]);
  let saving = false;
  let current = thread.status;
  for (const [value, label] of Object.entries(STATUS_LABEL)) {
    group.appendChild(el('button', {
      type: 'button', class: 'work-status-option', text: label, 'aria-pressed': String(current === value),
      onClick: async (event) => {
        if (saving || current === value) return;
        const pressed = event.currentTarget;
        saving = true;
        const options = group.querySelectorAll('button');
        for (const button of options) button.disabled = true;
        try {
          await repo.updateThread(thread.id, { status: value });
        } catch (error) {
          toast(error.message);
          return;
        } finally {
          saving = false;
          for (const button of options) button.disabled = false;
        }
        current = value;
        for (const button of options) button.setAttribute('aria-pressed', String(button === pressed));
        if (group.isConnected) onChange?.({ focusStatusId: thread.id });
        toast(`已将「${thread.title}」改为${label}`);
      },
    }));
  }
  return group;
}
