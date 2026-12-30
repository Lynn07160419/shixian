/**
 * 批量新建事线。
 *
 * 一次只想建一条的时候用首页那颗「＋ 新建」就够了；要一口气把
 * 手上一堆事都立起来时用这里 —— 一行一条，整段粘进去就行。
 * 建完后都留在首页，不跳进任何一条，方便接着往下建。
 */

import { el, isComposing } from '../dom.js';
import { sheet, toast } from '../ui.js';
import * as repo from '../repo.js';

// 从备忘、聊天记录里粘出来的清单常带序号或圆点，去掉它们，别把「1. 」写进标题
const LIST_MARKER = /^(?:[-*·•–—]\s+|[\d０-９]+[、)）]\s*|[\d０-９]+\.\s+|[\d０-９]+．(?![\d０-９])\s*|[（(][\d０-９]+[）)]\s*)/;

function titleLines(raw) {
  return String(raw).split(/\r?\n/).map((line) => line.trim().replace(LIST_MARKER, '').trim()).filter(Boolean);
}

export function parseTitles(raw) {
  const out = [];
  const seen = new Set();
  for (const title of titleLines(raw)) {
    const key = title.toLowerCase();
    if (seen.has(key)) continue; // 同一批里写了两次，只建一条
    seen.add(key);
    out.push(title);
  }
  return out;
}

export function bulkNewThreads({ onDone, initial = '' } = {}) {
  const input = el('textarea', {
    class: 'field bulk-field', value: initial,
    rows: 8, 'aria-label': '一行一条事线',
    placeholder: '输入或粘贴事项名称',
  });

  const err = el('div', {
    class: 'tiny',
    style: { color: 'var(--danger)', paddingTop: '7px', display: 'none' },
  });

  const counter = el('p', { class: 'small', role: 'status' });
  const preview = el('p', { class: 'tiny muted bulk-preview' });
  const submitBtn = el('button', { class: 'btn btn--primary grow', text: '建立', disabled: true });

  let closeSheet = null;
  let saving = false;

  function plan() {
    const all = titleLines(input.value);
    const seen = repo.knownTitles();
    const added = all.filter((title) => {
      const key = title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { all, added, skipped: all.length - added.length };
  }

  function refresh({ clearError = true } = {}) {
    const { all, added, skipped } = plan();
    const n = added.length;
    counter.textContent = all.length ? `将新建 ${n} 条${skipped ? `，跳过 ${skipped} 条重名` : ''}` : '';
    preview.textContent = n ? `${added.slice(0, 3).join('、')}${n > 3 ? '…' : ''}` : '';
    submitBtn.disabled = saving || n === 0;
    submitBtn.textContent = saving ? '建立中…' : '建立';
    if (clearError) {
      input.classList.remove('field--invalid');
      err.style.display = 'none';
    }
  }

  async function submit() {
    const { all, added } = plan();
    if (saving || !added.length) return;
    saving = true;
    input.disabled = true;
    submitBtn.disabled = true;
    submitBtn.textContent = '建立中…';
    try {
      const { created, duplicates } = await repo.createThreads(all);
      if (!created.length) {
        err.textContent = `这 ${duplicates} 条都已经有了`;
        err.style.display = 'block';
        return;
      }
      closeSheet?.();
      toast(`建好 ${created.length} 条${duplicates ? `，跳过 ${duplicates} 条重名的` : ''}`, { reaction: 'wow' });
      onDone?.(created.length);
    } catch (error) {
      err.textContent = error.message || '没建成，输入已保留，请重试';
      err.style.display = 'block';
    } finally {
      saving = false;
      input.disabled = false;
      refresh({ clearError: false });
    }
  }

  submitBtn.addEventListener('click', submit);

  input.addEventListener('input', () => refresh());

  // 回车换行，Ctrl/⌘ + 回车提交 —— 这里不能像单条新建那样回车就提交
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isComposing(e)) {
      e.preventDefault();
      submit();
    }
  });

  const s = sheet({
    title: '批量新建',
    description: '每行一件事。',
    footer: ({ close }) => {
      closeSheet = close;
      return el('div', { class: 'row' }, [
        el('button', { class: 'btn grow', text: '取消', onClick: close }),
        submitBtn,
      ]);
    },
  });

  s.body.appendChild(input);
  s.body.append(el('p', { class: 'tiny faint', text: '可以整段粘贴，会去掉常用的序号和圆点。' }), counter, preview);
  s.body.appendChild(err);
  s.body.appendChild(el('div', { style: { height: '10px' } }));

  refresh();
  setTimeout(() => input.focus(), 60);

  return s;
}
