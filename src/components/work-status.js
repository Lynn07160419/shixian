import { el } from '../dom.js';
import * as repo from '../repo.js';
import { toast } from '../ui.js';
import { choiceMenu } from './choice-menu.js';

export const STATUS_LABEL = { active: '推进中', waiting: '等回复', done: '已完结' };

export function pickWorkStatus(thread, onChange, onComplete) {
  const menu = choiceMenu({
    label: `切换「${thread.title}」的状态`, choices: Object.entries(STATUS_LABEL), value: thread.status, controlled: true,
    onSelect: async (status) => {
      if (status === 'done' && onComplete) return onComplete();
      const { button } = menu;
      button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-busy', 'true');
      try {
        await repo.updateThread(thread.id, { status });
        menu.setValue(status);
        button.dataset.status = status;
        onChange();
        toast(`已将「${thread.title}」改为${STATUS_LABEL[status]}`, { reaction: status === 'done' ? 'cheer' : null });
      } catch (error) {
        toast(error.message || '保存失败，请重试。');
      } finally {
        button.removeAttribute('aria-disabled');
        button.removeAttribute('aria-busy');
      }
    },
  });
  menu.node.classList.add('work-status-menu');
  menu.button.classList.add('work-status', 'work-status--picker');
  menu.button.dataset.status = thread.status;
  return menu.node;
}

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
        toast(`已将「${thread.title}」改为${label}`, { reaction: value === 'done' ? 'cheer' : null });
      },
    }));
  }
  return group;
}
