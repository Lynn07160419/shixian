import { el } from '../dom.js';
import { sheet, toast } from '../ui.js';
import { chat, readAssistantConfig, configureAssistant } from '../assistant.js';

export async function assistantSettings(onSaved) {
  let config;
  try { config = chat.config || await readAssistantConfig(); }
  catch (error) { toast(error.message); return; }
  let saving = false;
  const key = el('input', {
    class: 'field', type: 'password', autocomplete: 'off', spellcheck: false,
    'aria-label': 'API Key', placeholder: config.configured ? '已保存密钥，留空沿用' : '填写模型的 API Key',
  });
  const address = el('input', { class: 'field', type: 'url', value: config.base_url, 'aria-label': '接口地址', required: true });
  const model = el('input', { class: 'field', value: config.model, 'aria-label': '模型名称', required: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const save = el('button', { class: 'btn btn--primary', type: 'submit', text: '保存并连接' });
  const dialog = sheet({ title: '模型设置', canDismiss: () => !saving });
  const field = (label, input) => el('label', { class: 'assistant-config__field' }, [el('span', { class: 'field-label', text: label }), input]);
  const form = el('form', { class: 'assistant-config', onSubmit: submit }, [
    field('API Key', key),
    el('details', { open: config.base_url !== 'https://tokenhub.tencentmaas.com/v1' }, [
      el('summary', { text: '接口与模型' }), field('接口地址', address), field('模型名称', model),
    ]),
    el('p', { class: 'small muted', text: '开始对话后，模型会读取事线中的事项、待办和进展。' }),
    error, el('div', { class: 'assistant-config__actions' }, [save]),
  ]);
  dialog.body.appendChild(form);

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    saving = true;
    save.disabled = true;
    save.textContent = '正在连接…';
    error.textContent = '';
    try {
      await configureAssistant({ base_url: address.value.trim(), model: model.value.trim(), api_key: key.value.trim() });
      key.value = '';
      dialog.close();
      toast('模型已连接');
      onSaved?.();
    } catch (failure) {
      error.textContent = failure.name === 'TimeoutError' ? '模型连接超时，请稍后重试。' : failure.message;
    } finally {
      saving = false;
      save.disabled = false;
      save.textContent = '保存并连接';
    }
  }
}
