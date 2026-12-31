/** 进展时间线：按天分组，倒序。 */

import { el, glyph, previewLine } from '../dom.js';
import { sheet, objectUrl } from '../ui.js';
import { dayLabel, hm, ymd, fileSize, momentLabel, isBackfilled, truncate } from '../format.js';
import { kindOf, downloadName } from '../media.js';
import * as repo from '../repo.js';
import { editRecord } from './entry-actions.js';

export function renderTimeline(entries, { editing = false, onChange, currentThreadId = null, empty = true, branchTitles = null, filteredBranchId = null, expandedEntries = new Set() } = {}) {
  if (!entries.length) {
    if (!empty) return el('div');
    return el('div', { class: 'empty' }, [
      el('div', { class: 'empty__title', text: '这条线上还没有记录' }),
    ]);
  }

  const wrap = el('div', { class: 'timeline' });
  let lastDay = null;
  const today = ymd();

  // 只有一天、而且是今天的记录时，「今天」这个分组标题是多余的（每条自己带时间）
  const showDays = entries.some(entry => ymd(new Date(entry.occurred_at)) !== today);

  for (const entry of entries) {
    const day = ymd(new Date(entry.occurred_at));
    if (showDays && day !== lastDay) {
      wrap.appendChild(
        el('h2', { class: 'tl-day agenda-day__label', text: dayLabel(entry.occurred_at),
          dataset: { tone: day === today ? 'today' : 'normal' } })
      );
      lastDay = day;
    }
    wrap.appendChild(renderEntry(entry, { editing, onChange, currentThreadId, branchTitles, filteredBranchId, expandedEntries }));
  }

  return wrap;
}

function renderEntry(entry, { editing, onChange, currentThreadId, branchTitles, filteredBranchId, expandedEntries }) {
  // 父线的时间线里混着分支记的事，用文字标出所属分支。
  const branchIds = branchTitles
    ? [...new Set(entry.thread_ids)].filter((id) => id !== filteredBranchId && branchTitles.has(id))
    : [];
  const shownBranches = new Set(branchIds);

  // 已经在「属于哪一路」里说过的，就别再在「也挂在」里重复一遍
  const others = currentThreadId
    ? entry.threads.filter((t) => t.id !== Number(currentThreadId) && t.id !== filteredBranchId && !shownBranches.has(t.id))
    : [];

  const foot = el('div', { class: 'tl-item__foot' });

  if (isBackfilled(entry)) foot.appendChild(el('span', {
    class: 'tag tag--backfill', text: '补记', title: `记于 ${momentLabel(entry.created_at)}`,
  }));
  const sourceLabel = entry.source === 'ocr' ? '图片识字' : entry.source === 'voice' ? '语音' : null;
  if (sourceLabel) foot.appendChild(el('span', { class: 'tag', text: sourceLabel }));
  if (entry.edited) {
    foot.appendChild(el('span', { class: 'tag', text: '改过' }));
  }
  if (others.length) {
    foot.appendChild(
      el('span', { class: 'tiny faint', text: `也挂在：${others.map((t) => t.title).join('、')}` })
    );
  }

  const files = entry.attachments || [];
  const text = entry.content || (files.length ? '' : '这条记录的附件已移除');
  const preview = previewLine(text || repo.entryPreview(entry));
  const body = el('div', { class: 'tl-item__body', text });
  const time = el('time', { class: 'tl-item__time', dateTime: entry.occurred_at, text: hm(entry.occurred_at) });
  const node = el('article', { class: 'tl-item', dataset: { entryId: String(entry.id) } });
  const head = el('div', { class: 'tl-item__head' });
  node.append(head);
  if (!text && files.length === 1 && !branchIds.length && !foot.firstChild) {
    head.append(time, renderAttachments(files));
  } else if (preview !== text || files.length || branchIds.length || foot.firstChild) {
    const line = el('button', {
      class: 'tl-summary', type: 'button',
      onClick: () => {
        if (expandedEntries.has(entry.id)) expandedEntries.delete(entry.id);
        else expandedEntries.add(entry.id);
        draw();
      },
    }, [
      time, el('span', { class: 'tl-summary__text', text: preview }),
      branchIds.length ? el('span', { class: 'tl-summary__branches' }, branchIds.map(id =>
        el('span', { class: 'tag tag--branch', text: branchTitles.get(id) }))) : null,
      files.length > 1 ? el('span', {
        class: 'tl-summary__files', 'aria-label': `${files.length} 个附件`,
      }, [glyph('paperclip'), String(files.length)]) : null,
      el('span', { class: 'tl-summary__close', text: '收起' }),
    ]);
    head.append(line);
    if (text) node.append(body);
    if (files.length) node.append(renderAttachments(files, { compact: files.length === 1 }));
    if (foot.firstChild) node.append(foot);
    function draw() {
      const open = expandedEntries.has(entry.id);
      node.dataset.expanded = String(open);
      line.setAttribute('aria-expanded', String(open));
    }
    draw();
  } else {
    head.append(time, body);
  }
  if (editing) head.append(el('button', {
    class: 'btn btn--sm record-edit tl-item__edit', text: '编辑记录',
    'aria-label': `编辑记录：${truncate(repo.entryPreview(entry), 48)}`, 'aria-haspopup': 'dialog',
    onClick: () => editRecord(entry, {
      removableFrom: entry.threads.filter((thread) => thread.id === Number(currentThreadId) || branchTitles?.has(thread.id)),
      onChange,
    }),
  }));
  return node;
}

export function renderAttachments(list, { compact = false } = {}) {
  const strip = el('div', { class: 'atts' });

  for (const a of list) {
    const url = a.blob ? objectUrl(a.blob) : null;
    const isImg = (a.mime_type || '').startsWith('image/');

    const body = isImg && url
      ? el('button', { class: 'att__preview', 'aria-label': `查看图片：${a.file_name}`, onClick: () => previewImage(url, a.file_name) }, [el('img', { class: 'att__img', src: url, alt: a.file_name, loading: 'lazy' })])
      : el('a', {
          class: 'att__file',
          href: url || null,
          'aria-label': url ? `下载 ${a.file_name}` : `${a.file_name}，缺原文件`,
          'aria-disabled': url ? null : 'true',
          title: url ? a.file_name : '旧备份中没有这个附件文件',
          download: downloadName(a.file_name),
          onClick: (e) => { if (!url) e.preventDefault(); },
        }, [
          compact && url ? glyph('paperclip') : null,
          el('span', { class: 'att__kind', text: kindOf(a.mime_type) }),
          el('span', { class: 'att__name', text: a.file_name }),
          el('span', { class: 'att__size', text: url ? fileSize(a.size_bytes) : '缺原文件' }),
        ]);

    strip.appendChild(
      el('div', { class: `att${isImg ? ' att--img' : ''}`, dataset: { attachmentId: String(a.id) } }, [body])
    );
  }
  return strip;
}

/** 页内看大图，不开新窗口（移动端弹窗常被拦） */
function previewImage(url, name) {
  const s = sheet({ title: name });
  s.body.appendChild(
    el('img', {
      src: url,
      alt: name,
      style: { width: '100%', height: 'auto', borderRadius: '4px', display: 'block' },
    })
  );
  s.body.appendChild(el('div', { style: { height: '10px' } }));
  s.body.appendChild(
    el('a', {
      class: 'btn btn--block',
      href: url,
      download: downloadName(name),
      text: '下载图片',
    })
  );
}
